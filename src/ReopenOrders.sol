// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IMarketClock} from "./interfaces/IMarketClock.sol";
import {IERC20} from "./interfaces/IERC20.sol";
import {MulDiv} from "./lib/MulDiv.sol";
import {SafeTransfer} from "./lib/SafeTransfer.sol";

/// @dev The Chainlink reads this contract makes.
interface IPriceFeed {
    function decimals() external view returns (uint8);
    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}

/// @dev The Uniswap v3 pool functions this contract calls.
interface IV3Pool {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function fee() external view returns (uint24);
    function slot0()
        external
        view
        returns (uint160 sqrtPriceX96, int24 tick, uint16, uint16, uint16, uint8, bool);
    function observe(uint32[] calldata secondsAgos)
        external
        view
        returns (int56[] memory tickCumulatives, uint160[] memory);
    function swap(address recipient, bool zeroForOne, int256 amountSpecified, uint160 sqrtPriceLimitX96, bytes calldata)
        external
        returns (int256 amount0, int256 amount1);
}

interface IV3Factory {
    function getPool(address tokenA, address tokenB, uint24 fee) external view returns (address);
}

/// @title ReopenOrders
/// @notice "Buy $500 of this stock token, but only once its market is open and the price is within 0.25% of the
///         market price." A stock token keeps trading while the stock's market is shut, with nothing holding it to
///         the stock. An order here waits that out: it fills only when MarketClock says the market is open, the
///         Chainlink feed is fresh, and the token can be bought near the feed's price.
///
/// @dev THE MONEY NEVER SITS HERE. An order is a written instruction plus an ERC-20 allowance. The buyer's dollars
///      stay in the buyer's wallet until the fill, which moves them from the buyer straight to the pool and the
///      tokens from the pool straight to the buyer, in one transaction or not at all. This contract holds no
///      balance before, during or after a fill, so there is nothing in it to steal and nothing to withdraw. Tokens
///      sent to it by mistake cannot be returned.
///
///      WHO CAN DO WHAT. Only the buyer can place or cancel an order. Anyone can call `fill`. The caller cannot set
///      the price, the pool, the recipient or the amount, but does pick the moment and which order goes first. There
///      is no owner, no fee, no pause and no upgrade, and the markets are fixed at deployment.
///
///      THE LIMIT IS THE PRICE TO EXPECT. A caller with enough money can hold the pool's price up near a buyer's limit
///      for longer than rule 5 looks back, then fill. Rules 5 and 6 make the quick versions fail and the slow one
///      costly and risky, but only the limit bounds what a buyer pays. That is why MAX_PREMIUM_BPS is small.
///
///      WHEN A FILL GOES THROUGH. All of these, or it reverts and nothing moves:
///        1. the order is open and not past its deadline;
///        2. MarketClock says the primary market is open (regime not UNKNOWN or CLOSED, cap above zero, no issuer
///           halt), from an attestation that MarketClock still accepts (up to 30 minutes old) and that the next bell
///           it names has not overtaken; with `regularOnly`, the regular US session;
///        3. MarketClock shows no corporate action. It learns of one at the attestor's next write, not the instant
///           it is applied;
///        4. the feed updated within MAX_FEED_AGE;
///        5. the pool's price has not just been pushed up: spot is at most MAX_PUSH_TICKS (about 0.1%) dearer than
///           each of its averages over the last four stretches of WINDOW_SECONDS. Four short averages instead of one
///           long one, because a single second at an extreme price moves a long average as far as two minutes at a
///           mild one;
///        6. after the swap the pool is still within MAX_IMPACT_TICKS (about 0.3%) of those averages, so the stock was
///           there to buy near that price and not offered only at the buyer's limit;
///        7. the whole amount is spent, and the tokens that actually arrive cost the buyer, pool fee and price
///           impact included, at most the feed price plus the buyer's own `maxPremiumBps`;
///        8. they do not cost less than the feed price minus MAX_DISCOUNT_BPS. A token that cheap in an open market
///           means the feed or the token is wrong, and the buyer asked for a price near the market.
///
///      WHAT IT TRUSTS. MarketClock is written by Curb's attestor (its admin can add others). A wrong "open" cannot
///      fill an order at a bad price by itself: rules 4, 7 and 8 still need a Chainlink price under an hour old and a
///      pool price near it. A wrong "shut" only delays a fill. After a short trading halt, a feed price from just
///      before it still counts for up to MAX_FEED_AGE. Chainlink's feed, the token's issuer and the Uniswap v3 pool
///      are trusted as they are by anyone trading there. The quote coin (USDG or USDC) is counted as one dollar: if it
///      is worth less, the pool asks for more of it, which counts against the buyer's limit like any other cost.
///
///      ALLOWANCES. Orders in the same coin share one allowance and one balance. If they do not cover an order when
///      it could fill, that fill reverts and the order stays open. Setting the allowance to zero pauses every order;
///      a later approval, for whatever reason, brings back those not yet cancelled or past their deadline. To end an
///      order, cancel it.
contract ReopenOrders {
    using SafeTransfer for address;

    /// @dev One stock token and where its price and its liquidity come from. Fixed at deployment.
    struct Market {
        address wrapper; // the stock token, as MarketClock knows it; 18 decimals
        address quote; // the dollar coin the pool trades against; 6 decimals
        address pool; // Uniswap v3
        address feed; // Chainlink, dollars per wrapped token
        bool wrapperIsToken0;
    }

    enum Status {
        NONE,
        OPEN,
        FILLED,
        CANCELLED
    }

    struct Order {
        address buyer;
        uint96 amountIn; // quote coin, 6 decimals
        uint40 placedAt;
        uint40 deadline;
        uint16 maxPremiumBps;
        uint8 market;
        bool regularOnly;
        Status status;
    }

    /// @notice Why an order cannot fill right now. READY means every check that can be made without trading passes;
    ///         the price itself, and whether the coin or the token will move at all, is only known by simulating `fill`.
    enum Verdict {
        READY,
        NOT_OPEN, // filled, cancelled, or never placed
        EXPIRED,
        CLOCK_NOT_WATCHING, // MarketClock's attestation is missing or stale
        MARKET_SHUT,
        NOT_REGULAR_SESSION,
        CORPORATE_ACTION,
        FEED_STALE,
        PRICE_PUSHED_UP, // or the price has jumped by itself: the contract cannot tell, and waits either way
        NOT_FUNDED // the buyer's balance or allowance does not cover the order
    }

    error BadMarket();
    error BadAmount();
    error BadPremium();
    error BadDeadline();
    error NotBuyer();
    error OrderNotOpen();
    error CannotFill(Verdict why);
    error PoolRanOut(uint256 spent, uint256 amountIn);
    error TooDear(uint256 received, uint256 minimum);
    error TooCheap(uint256 received, uint256 maximum);
    error MovedThePool();
    error Busy();
    error UnexpectedCallback();
    error ZeroAddress();

    event Placed(
        uint256 indexed id,
        address indexed buyer,
        uint8 indexed market,
        uint256 amountIn,
        uint16 maxPremiumBps,
        bool regularOnly,
        uint40 deadline
    );
    event Cancelled(uint256 indexed id);
    /// @param feedPrice The Chainlink answer the limit was measured from.
    event Filled(uint256 indexed id, address indexed buyer, address indexed caller, uint256 amountIn, uint256 received, uint256 feedPrice);

    /// @notice Smallest order: one dollar.
    uint256 public constant MIN_ORDER = 1e6;
    /// @notice The most a buyer can allow above the feed price: 1%.
    uint16 public constant MAX_PREMIUM_BPS = 100;
    /// @notice Rule 8: 2% below the feed price.
    uint256 public constant MAX_DISCOUNT_BPS = 200;
    uint256 public constant MAX_ORDER_LIFE = 30 days;
    /// @notice Rule 4.
    uint256 public constant MAX_FEED_AGE = 1 hours;
    /// @notice Rule 5: four averages of this length, back to back, ending now.
    uint32 public constant WINDOW_SECONDS = 30;
    uint32 internal constant WINDOWS = 4;
    int256 public constant MAX_PUSH_TICKS = 10;
    /// @notice Rule 6.
    int256 public constant MAX_IMPACT_TICKS = 30;

    uint256 internal constant BPS = 10_000;
    /// @dev Uniswap v3's TickMath.MIN_SQRT_RATIO + 1 and MAX_SQRT_RATIO - 1: no price limit of the pool's own. The
    ///      buyer's limit is checked on what arrives.
    uint160 internal constant MIN_SQRT = 4_295_128_740;
    uint160 internal constant MAX_SQRT = 1_461_446_703_485_210_103_287_273_052_203_988_822_378_723_970_341;

    /// @notice Curb's MarketClock.
    IMarketClock public immutable CLOCK;
    /// @notice Largest order, in the quote coin's units.
    uint256 public immutable MAX_ORDER;

    Market[] internal _markets;
    /// @dev Per market: 10^(18 + feed decimals - quote decimals), so fair tokens = amountIn * scale / feed price.
    uint256[] internal _scale;
    Order[] internal _orders;
    mapping(address => uint256[]) internal _idsOf;

    /// @dev IDLE, or the order being filled plus one, or PAID once the pool has had its money. Both the re-entrancy
    ///      lock and how the pool's callback knows whose money to move. `fill` sets it and clears it; the callback
    ///      moves it to PAID, so a pool that asks twice in one swap is refused the second time.
    uint256 internal _filling;
    uint256 internal constant IDLE = 0;
    uint256 internal constant PAID = type(uint256).max;

    /// @param factory Uniswap v3's factory on this chain. Every pool must be one it made.
    constructor(IMarketClock clock, IV3Factory factory, uint256 maxOrder, Market[] memory markets) {
        if (address(clock) == address(0) || address(factory) == address(0)) revert ZeroAddress();
        if (maxOrder < MIN_ORDER || maxOrder > type(uint96).max) revert BadAmount();
        if (markets.length == 0 || markets.length > type(uint8).max) revert BadMarket();
        CLOCK = clock;
        MAX_ORDER = maxOrder;
        for (uint256 i; i < markets.length; ++i) {
            Market memory m = markets[i];
            if (IERC20(m.wrapper).decimals() != 18 || IERC20(m.quote).decimals() != 6) revert BadMarket();
            IV3Pool pool = IV3Pool(m.pool);
            (address t0, address t1) = m.wrapperIsToken0 ? (m.wrapper, m.quote) : (m.quote, m.wrapper);
            if (pool.token0() != t0 || pool.token1() != t1) revert BadMarket();
            if (factory.getPool(t0, t1, pool.fee()) != m.pool) revert BadMarket();
            uint256 feedDecimals = IPriceFeed(m.feed).decimals();
            if (feedDecimals > 18) revert BadMarket();
            _markets.push(m);
            _scale.push(10 ** (12 + feedDecimals));
            _drift(_markets[i]); // reverts on a pool that does not keep enough price history for rule 5
        }
    }

    // --- the buyer -----------------------------------------------------------------------------------------

    /// @notice Place an order. Approve this contract for at least `amountIn` of the market's quote coin as well, or
    ///         it cannot fill. An order placed while the market is open can fill straight away.
    /// @param amountIn Dollars to spend, in the quote coin (6 decimals), pool fee included.
    /// @param maxPremiumBps The most to pay above the Chainlink price, in hundredths of a percent, all in. Expect to
    ///        pay up to it.
    /// @param regularOnly Fill only in the regular US session, not in extended or overnight trading.
    /// @param deadline Unix seconds. The order cannot fill after this.
    function place(uint8 market, uint256 amountIn, uint16 maxPremiumBps, bool regularOnly, uint40 deadline)
        external
        returns (uint256 id)
    {
        if (market >= _markets.length) revert BadMarket();
        if (amountIn < MIN_ORDER || amountIn > MAX_ORDER) revert BadAmount();
        if (maxPremiumBps > MAX_PREMIUM_BPS) revert BadPremium();
        if (deadline <= block.timestamp || deadline > block.timestamp + MAX_ORDER_LIFE) revert BadDeadline();
        id = _orders.length;
        _orders.push(
            Order({
                buyer: msg.sender,
                amountIn: uint96(amountIn), // at most MAX_ORDER, which fits
                placedAt: uint40(block.timestamp),
                deadline: deadline,
                maxPremiumBps: maxPremiumBps,
                market: market,
                regularOnly: regularOnly,
                status: Status.OPEN
            })
        );
        _idsOf[msg.sender].push(id);
        emit Placed(id, msg.sender, market, amountIn, maxPremiumBps, regularOnly, deadline);
    }

    /// @notice Cancel an order that has not filled. Works at any time, market open or shut, expired or not.
    function cancel(uint256 id) external {
        if (id >= _orders.length) revert OrderNotOpen();
        Order storage o = _orders[id];
        if (msg.sender != o.buyer) revert NotBuyer();
        if (o.status != Status.OPEN) revert OrderNotOpen();
        o.status = Status.CANCELLED;
        emit Cancelled(id);
    }

    // --- the fill ------------------------------------------------------------------------------------------

    /// @notice Fill an order if every rule in the contract notes holds; revert otherwise. Anyone may call.
    /// @return received Stock tokens the buyer received.
    function fill(uint256 id) external returns (uint256 received) {
        if (_filling != IDLE) revert Busy();
        Verdict v = check(id);
        if (v != Verdict.READY) revert CannotFill(v);

        Order storage o = _orders[id];
        (uint256 feedPrice,) = _feed(_markets[o.market].feed); // `check` has proved it fresh and positive
        o.status = Status.FILLED;
        _filling = id + 1;
        received = _buy(_markets[o.market], o.buyer, o.amountIn);
        _filling = IDLE;

        if (_drift(_markets[o.market]) > MAX_IMPACT_TICKS * int256(uint256(WINDOW_SECONDS))) revert MovedThePool();

        // fair tokens = dollars / feedPrice. One division each, and the minimum rounded against the fill, so what the
        // buyer pays per token is never past the limit, not even by rounding.
        uint256 dollars = o.amountIn * _scale[o.market];
        uint256 minimum = MulDiv.mulDiv(dollars, BPS, feedPrice * (BPS + o.maxPremiumBps)) + 1;
        if (received < minimum) revert TooDear(received, minimum);
        uint256 maximum = MulDiv.mulDiv(dollars, BPS, feedPrice * (BPS - MAX_DISCOUNT_BPS));
        if (received > maximum) revert TooCheap(received, maximum);
        emit Filled(id, o.buyer, msg.sender, o.amountIn, received, feedPrice);
    }

    /// @dev Swap the buyer's dollars for the stock token, pool to buyer, and count what actually arrived.
    function _buy(Market storage m, address buyer, uint256 amountIn) internal returns (uint256) {
        IERC20 wrapper = IERC20(m.wrapper);
        uint256 before = wrapper.balanceOf(buyer);
        bool zeroForOne = !m.wrapperIsToken0; // the quote coin goes in
        IV3Pool(m.pool).swap(buyer, zeroForOne, int256(amountIn), zeroForOne ? MIN_SQRT : MAX_SQRT, "");
        return wrapper.balanceOf(buyer) - before;
    }

    /// @notice Uniswap v3 asks for its payment here, mid-swap. Moves the buyer's dollars from the buyer to the pool.
    /// @dev Only the pool of the order being filled is answered, only while it is being filled, only once, and only
    ///      for exactly the order's amount. A pool that could not use the whole amount asks for less, and the fill reverts.
    function uniswapV3SwapCallback(int256 amount0Delta, int256 amount1Delta, bytes calldata) external {
        uint256 filling = _filling;
        if (filling == IDLE || filling == PAID) revert UnexpectedCallback();
        Order storage o = _orders[filling - 1];
        Market storage m = _markets[o.market];
        if (msg.sender != m.pool) revert UnexpectedCallback();
        int256 owed = m.wrapperIsToken0 ? amount1Delta : amount0Delta;
        uint256 amountIn = o.amountIn;
        if (owed != int256(amountIn)) revert PoolRanOut(owed > 0 ? uint256(owed) : 0, amountIn);
        _filling = PAID;
        m.quote.safeTransferFrom(o.buyer, m.pool, amountIn);
    }

    // --- views ---------------------------------------------------------------------------------------------

    /// @notice Whether an order could fill now, and if not, the first reason why. Says nothing about rules 6 to 8, or
    ///         about a coin or token that refuses to move: for those, simulate `fill`.
    function check(uint256 id) public view returns (Verdict) {
        if (id >= _orders.length) return Verdict.NOT_OPEN;
        Order storage o = _orders[id];
        if (o.status != Status.OPEN) return Verdict.NOT_OPEN;
        if (block.timestamp > o.deadline) return Verdict.EXPIRED;
        Market storage m = _markets[o.market];

        IMarketClock.Regime r = CLOCK.regime(m.wrapper);
        if (r == IMarketClock.Regime.UNKNOWN) return Verdict.CLOCK_NOT_WATCHING;
        if (CLOCK.isInMultiplierBlackout(m.wrapper)) return Verdict.CORPORATE_ACTION;
        IMarketClock.State memory st = CLOCK.stateOf(m.wrapper);
        if (r == IMarketClock.Regime.CLOSED || CLOCK.primaryCapNow(m.wrapper) == 0 || st.halted) return Verdict.MARKET_SHUT;
        // Past the next bell it named, the attestation describes a session that is over.
        if (st.nextTransitionAt != 0 && block.timestamp >= st.nextTransitionAt) return Verdict.CLOCK_NOT_WATCHING;
        if (o.regularOnly && r != IMarketClock.Regime.MARKET) return Verdict.NOT_REGULAR_SESSION;

        (uint256 price, uint256 age) = _feed(m.feed);
        if (price == 0 || age > MAX_FEED_AGE) return Verdict.FEED_STALE;
        if (_drift(m) > MAX_PUSH_TICKS * int256(uint256(WINDOW_SECONDS))) return Verdict.PRICE_PUSHED_UP;
        if (
            IERC20(m.quote).balanceOf(o.buyer) < o.amountIn
                || IERC20(m.quote).allowance(o.buyer, address(this)) < o.amountIn
        ) return Verdict.NOT_FUNDED;
        return Verdict.READY;
    }

    function orderCount() external view returns (uint256) {
        return _orders.length;
    }

    function orderOf(uint256 id) external view returns (Order memory) {
        return _orders[id];
    }

    /// @notice Every order an address has placed, oldest first, whatever became of it.
    function idsOf(address buyer) external view returns (uint256[] memory) {
        return _idsOf[buyer];
    }

    function marketCount() external view returns (uint256) {
        return _markets.length;
    }

    function marketOf(uint256 i) external view returns (Market memory) {
        return _markets[i];
    }

    /// @dev The feed's answer (0 if it is not positive) and seconds since it moved.
    function _feed(address feed) internal view returns (uint256 price, uint256 age) {
        (, int256 answer,, uint256 updatedAt,) = IPriceFeed(feed).latestRoundData();
        price = answer > 0 ? uint256(answer) : 0;
        age = updatedAt >= block.timestamp ? 0 : block.timestamp - updatedAt;
    }

    /// @dev Rules 5 and 6: how much dearer the stock token is now than in the cheapest of the last WINDOWS averages, in
    ///      ticks times WINDOW_SECONDS so that nothing is lost to rounding. The pool's tick is log(token1 per token0):
    ///      when the stock token is token0 a higher tick means it is dearer, and when it is token1 a lower one does. A
    ///      push in this block does not move any average.
    function _drift(Market storage m) internal view returns (int256 most) {
        uint32[] memory ago = new uint32[](WINDOWS + 1);
        for (uint32 i; i < WINDOWS; ++i) ago[i] = (WINDOWS - i) * WINDOW_SECONDS;
        (int56[] memory cumulative,) = IV3Pool(m.pool).observe(ago);
        (, int24 tick,,,,,) = IV3Pool(m.pool).slot0();
        most = type(int256).min;
        for (uint256 i; i < WINDOWS; ++i) {
            int256 d = int256(tick) * int256(uint256(WINDOW_SECONDS)) - (int256(cumulative[i + 1]) - int256(cumulative[i]));
            if (!m.wrapperIsToken0) d = -d;
            if (d > most) most = d;
        }
    }
}
