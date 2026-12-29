// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test, console2} from "forge-std/Test.sol";
import {ReopenOrders, IV3Factory} from "../src/ReopenOrders.sol";
import {MarketClock} from "../src/MarketClock.sol";
import {IMarketClock} from "../src/interfaces/IMarketClock.sol";
import {IERC20} from "../src/interfaces/IERC20.sol";
import {MockERC20} from "./mocks/MockERC20.sol";
import {MockFeed, MockV3Factory, MockV3Pool} from "./mocks/MockV3Pool.sol";
import {SimV3Pool} from "./mocks/SimV3Pool.sol";

contract RawToken {
    uint256 public nonce;

    function bump() external { ++nonce; }
    function getCurrentMultiplier() external view returns (uint256, uint256, uint256) { return (1e18, 0, nonce); }
}

/// What the tests need of a pool, so the same attacks can run against another implementation.
interface IPool {
    function slot0() external view returns (uint160, int24, uint16, uint16, uint16, uint8, bool);
    function swap(address, bool, int256, uint160, bytes calldata) external returns (int256, int256);
    function mint(address, int24, int24, uint128, bytes calldata) external returns (uint256, uint256);
    function burn(int24, int24, uint128) external returns (uint256, uint256);
    function collect(address, int24, int24, uint128, uint128) external returns (uint128, uint128);
}

/// Trades and provides liquidity with its own money. The quote coin is token0 and the stock token1, as in four of the
/// five live pools, so "dearer" is a lower tick.
contract Trader {
    IPool immutable pool;
    ReopenOrders immutable orders;
    IERC20 immutable quote;
    IERC20 immutable stock;
    SimV3Pool immutable math; // for sqrtAt only

    constructor(IPool p, ReopenOrders o, IERC20 q, IERC20 s, SimV3Pool m) { (pool, orders, quote, stock, math) = (p, o, q, s, m); }

    function _price() internal view returns (uint160 s) { (s,,,,,,) = pool.slot0(); }

    /// Buy the stock until the pool is at `to`.
    function buyTo(int24 to) public {
        uint160 limit = math.sqrtAt(to);
        if (_price() > limit) pool.swap(address(this), true, int256(quote.balanceOf(address(this))), limit, "");
    }

    /// Sell stock we hold until the pool is at `to` or we have none left.
    function sellTo(int24 to) public {
        uint256 have = stock.balanceOf(address(this));
        uint160 limit = math.sqrtAt(to);
        if (_price() < limit && have != 0) pool.swap(address(this), false, int256(have), limit, "");
    }

    /// One transaction: come back to `level`, fill every order, selling back to `level` after each, then sell
    /// the rest down to `end`.
    function harvest(uint256[] calldata ids, int24 level, int24 end) public {
        sellTo(level);
        for (uint256 i; i < ids.length; ++i) {
            orders.fill(ids[i]);
            sellTo(level);
        }
        sellTo(end);
    }

    /// One transaction: push up to `level`, fill every order there, sell out.
    function pushAndHarvest(uint256[] calldata ids, int24 level, int24 end) external {
        buyTo(level);
        harvest(ids, level, end);
    }

    function provide(int24 lo, int24 hi, uint128 l) public { pool.mint(address(this), lo, hi, l, ""); }

    function withdraw(int24 lo, int24 hi, uint128 l) public {
        pool.burn(lo, hi, l);
        pool.collect(address(this), lo, hi, type(uint128).max, type(uint128).max);
    }

    /// One transaction by a liquidity provider: take the book away, offer the stock at `wall` only, fill, put it back.
    function thinAndFill(uint256 id, int24 lo, int24 hi, uint128 l, int24 wall, uint128 wallL) external {
        withdraw(lo, hi, l);
        provide(wall - 10, wall, wallL);
        orders.fill(id);
        withdraw(wall - 10, wall, wallL);
    }

    function uniswapV3SwapCallback(int256 a, int256 b, bytes calldata) external {
        require(msg.sender == address(pool));
        if (a > 0) quote.transfer(msg.sender, uint256(a));
        if (b > 0) stock.transfer(msg.sender, uint256(b));
    }

    function uniswapV3MintCallback(uint256 a, uint256 b, bytes calldata) external {
        require(msg.sender == address(pool));
        if (a > 0) quote.transfer(msg.sender, a);
        if (b > 0) stock.transfer(msg.sender, b);
    }
}

/// Attacks on ReopenOrders, from an adversarial review of its first version (29 Dec 2026). `test_FIXED_` worked then and
/// is refused now, `test_HELD_` never worked, and `test_KNOWN_` still works: each one is bounded, and is written down in
/// the contract's notes. The buyers here allow the most the contract accepts, 1%, unless a test says otherwise.
/// The pool is shaped like the live wSPCXx/USDG pool on 29 Dec 2026: moving it 45 ticks dearer took about $5,400, 490
/// ticks $59,000, 4,200 ticks $302,000, and past about 15,400 ticks there was almost nothing left to buy.
contract ReopenOrdersAttacksTest is Test {
    uint256 constant T0 = 1_798_540_000;
    uint256 constant USD = 1e6;
    int24 constant START = 225_920;
    uint256 constant LIQ = 1.945e17;

    MarketClock clock;
    RawToken raw;
    MockV3Factory factory;
    MockERC20 usdg;
    MockERC20 stock;
    MockFeed feed;
    SimV3Pool math;
    IPool pool;
    ReopenOrders orders;
    Trader attacker;
    Trader others;
    uint256 price; // the feed's, 8 decimals, equal to the pool's at the start

    function setUp() public virtual {
        vm.warp(T0);
        raw = new RawToken();
        address[] memory a = new address[](1);
        a[0] = address(this);
        clock = new MarketClock(address(this), a);
        _tokens();
        feed = new MockFeed();
        clock.registerAsset(address(stock), address(raw), "XNAS", 1);
        _pool();
        (uint160 s,,,,,,) = pool.slot0();
        price = (1e20 << 96) / (uint256(s) * uint256(s) >> 96);
        vm.warp(block.timestamp + 10 minutes); // rule 5 needs two minutes of history before the contract can be deployed
        orders = new ReopenOrders(clock, IV3Factory(address(factory)), 1_000 * USD, _market(address(pool)));
        attacker = new Trader(pool, orders, usdg, stock, math);
        others = new Trader(pool, orders, usdg, stock, math);
        usdg.mint(address(others), 1e15);
        stock.mint(address(others), 1e27);
        _book();
        vm.warp(block.timestamp + 1 hours);
        _open();
    }

    function _tokens() internal virtual {
        usdg = new MockERC20("USDG", "USDG", 6);
        stock = new MockERC20("Stock", "wX", 18);
    }

    function _pool() internal virtual {
        factory = new MockV3Factory();
        math = new SimV3Pool(address(factory), address(usdg), address(stock), START);
        pool = IPool(address(math));
        factory.set(address(usdg), address(stock), 500, address(pool));
    }

    function _book() internal virtual {
        others.provide(START - 15_440, START + 15_440, uint128(LIQ * 43 / 100));
        others.provide(START - 1_540, START + 1_540, uint128(LIQ * 10 / 100));
        others.provide(START - 800, START + 800, uint128(LIQ * 22 / 100));
        others.provide(START - 510, START + 510, uint128(LIQ * 25 / 100));
    }

    function _market(address p) internal view returns (ReopenOrders.Market[] memory m) {
        m = new ReopenOrders.Market[](1);
        m[0] = ReopenOrders.Market(address(stock), address(usdg), p, address(feed), false);
    }

    function _open() internal {
        clock.attest(address(stock), IMarketClock.Regime.MARKET, 20_000_000, 0, false, 0);
        feed.set(int256(price), block.timestamp);
    }

    function _buyers(uint256 n, uint16 bps) internal returns (uint256[] memory ids) {
        ids = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            address b = address(uint160(0xB000 + orders.orderCount()));
            usdg.mint(b, 1_000 * USD);
            vm.startPrank(b);
            usdg.approve(address(orders), 1_000 * USD);
            ids[i] = orders.place(0, 1_000 * USD, bps, false, uint40(block.timestamp + 7 days));
            vm.stopPrank();
        }
    }

    /// What an order cost over the feed, in dollars (6 decimals).
    function _overpaid(uint256 id) internal view returns (uint256) {
        ReopenOrders.Order memory o = orders.orderOf(id);
        assertEq(uint8(o.status), uint8(ReopenOrders.Status.FILLED), "filled");
        uint256 worth = stock.balanceOf(o.buyer) * price / 1e20;
        return o.amountIn > worth ? o.amountIn - worth : 0;
    }

    function _total(uint256[] memory ids) internal view returns (uint256 t) {
        for (uint256 i; i < ids.length; ++i) t += _overpaid(ids[i]);
    }

    function _profit(uint256 start) internal view returns (int256) {
        assertEq(stock.balanceOf(address(attacker)), 0, "sold out: the profit is all dollars");
        return int256(usdg.balanceOf(address(attacker))) - int256(start);
    }

    /// Dollars plus stock at the feed price: for an attacker who starts with stock to sell.
    function _wealth() internal view returns (uint256) {
        return usdg.balanceOf(address(attacker)) + stock.balanceOf(address(attacker)) * price / 1e20;
    }

    function _next(uint256 dt) internal {
        vm.warp(block.timestamp + dt);
        vm.roll(block.number + dt);
    }

    // --- 1. rule 5 and the pool price ----------------------------------------------------------------------

    /// Nothing manipulated: what $1,000 costs. The baseline for everything below.
    function test_baseline_honestFill() public {
        uint256[] memory ids = _buyers(1, 100);
        orders.fill(ids[0]);
        console2.log("honest $1,000 fill costs over the feed, dollars e6", _overpaid(ids[0]));
        assertLt(_overpaid(ids[0]), 1_500_000);
    }

    function _refused(uint256[] memory ids, int24 level, string memory why) internal {
        assertEq(uint8(orders.check(ids[0])), uint8(ReopenOrders.Verdict.PRICE_PUSHED_UP), why);
        vm.expectRevert();
        attacker.harvest(ids, level, 887_271);
        // And coming down to the limit first does not make it fillable either.
        attacker.sellTo(level);
        vm.expectRevert(abi.encodeWithSelector(ReopenOrders.CannotFill.selector, ReopenOrders.Verdict.PRICE_PUSHED_UP));
        orders.fill(ids[0]);
    }

    /// Push to just under the limit and wait. One average over two minutes let this through after 91 seconds.
    function test_FIXED_holdForLessThanTwoMinutes() public {
        uint256[] memory ids = _buyers(10, 100);
        usdg.mint(address(attacker), 60_000 * USD);
        attacker.buyTo(START - 90);
        _next(91);
        assertEq(uint8(orders.check(ids[0])), uint8(ReopenOrders.Verdict.PRICE_PUSHED_UP));
        _next(24); // 115 seconds: 90 ticks are still 15 past the oldest average. From 117 they are within 10, and allowed.
        _refused(ids, START - 90, "hold");
    }

    /// The average is of ticks over time, so one second at an extreme price moved a single long average as far as two
    /// minutes at a mild one. With four short averages it moves only the one it falls in.
    function test_FIXED_oneSecondSpike() public {
        uint256[] memory ids = _buyers(40, 100);
        usdg.mint(address(attacker), 2_000_000 * USD);
        attacker.buyTo(START - 58_000); // past about 15,440 there is nothing to buy, so the rest of the way is free
        _next(1);
        _refused(ids, START - 90, "spike");
    }

    function test_FIXED_tenSecondSpike() public {
        uint256[] memory ids = _buyers(15, 100);
        usdg.mint(address(attacker), 1_000_000 * USD);
        attacker.buyTo(START - 5_800);
        _next(10);
        _refused(ids, START - 90, "spike");
    }

    /// Rule 5 forgets after two minutes, so somebody willing to hold the price up for longer, against everyone who would
    /// sell into it, still charges the buyers what they allowed. The limit bounds it: a 1% limit here, or 0.25%.
    function test_KNOWN_aLongHoldChargesTheLimit_andNoMore() public {
        uint256 snap = vm.snapshotState();
        uint16[2] memory bps = [uint16(100), 25];
        int24[2] memory level = [START - 90, START - 12];
        // At 0.25% there is so little room that the stock bought on the way up runs out after two orders.
        uint256[2] memory n = [uint256(10), 2];
        for (uint256 k; k < 2; ++k) {
            // Pushed while the market is shut, harvested at the first feed update after it opens.
            clock.attest(address(stock), IMarketClock.Regime.CLOSED, 0, 0, false, 0);
            uint256[] memory ids = _buyers(n[k], bps[k]);
            uint256 capital = 60_000 * USD;
            usdg.mint(address(attacker), capital);
            _next(1 hours);
            attacker.buyTo(level[k]);
            _next(5 minutes);
            _open();
            attacker.harvest(ids, level[k], 887_271);
            console2.log("limit in bps, $1,000 buyers, paid over the feed in dollars e6", bps[k], n[k], _total(ids));
            console2.log("attacker's profit, dollars e6");
            console2.logInt(_profit(capital));
            assertLe(_total(ids), n[k] * 1_000 * USD * uint256(bps[k]) / 10_000, "never past the limit");
            vm.revertToState(snap);
        }
    }

    /// Inside one transaction the push is limited to 10 ticks. What that is worth, for one order and for twenty. The
    /// attacker holds stock to sell into the orders, counted at the feed price.
    function test_KNOWN_oneTransactionTakesATenthOfAPercent() public {
        uint256 snap = vm.snapshotState();
        for (uint256 k; k < 2; ++k) {
            uint256[] memory ids = _buyers(k == 0 ? 1 : 20, 50);
            usdg.mint(address(attacker), 10_000 * USD);
            stock.mint(address(attacker), 20_000 * USD * 1e20 / price);
            uint256 before = _wealth();
            attacker.pushAndHarvest(ids, START - 10, START);
            console2.log("orders, buyers paid over the feed, dollars e6", ids.length, _total(ids));
            console2.log("attacker's gain, dollars e6");
            console2.logInt(int256(_wealth()) - int256(before));
            assertLt(_total(ids), ids.length * 2 * USD, "a fifth of a percent at the very most, honest cost included");
            vm.revertToState(snap);
        }
    }

    /// A liquidity provider takes the book away and offers the stock at the buyer's limit only, all in the transaction that
    /// calls `fill`. The price never moves beforehand, so only the look after the swap can see it.
    function test_FIXED_aLiquidityProviderOffersOnlyAtTheLimit() public {
        uint16[4] memory share = [uint16(1000), 990, 950, 900]; // of the liquidity in range, in tenths of a percent
        uint256 snap = vm.snapshotState();
        for (uint256 k; k < share.length; ++k) {
            uint128 mine = uint128(LIQ * share[k] / 1000);
            _replaceBook(uint128(LIQ) - mine);
            usdg.mint(address(attacker), 1e13);
            stock.mint(address(attacker), 1e24);
            attacker.provide(START - 15_440, START + 15_440, mine);
            _next(10 minutes);
            _open();
            uint256[] memory ids = _buyers(1, 100);
            assertEq(uint8(orders.check(ids[0])), uint8(ReopenOrders.Verdict.READY));
            vm.expectRevert(ReopenOrders.MovedThePool.selector);
            attacker.thinAndFill(ids[0], START - 15_440, START + 15_440, mine, START - 80, 1e18);
            vm.revertToState(snap);
        }
    }

    function _replaceBook(uint128 rest) internal virtual {
        others.withdraw(START - 15_440, START + 15_440, uint128(LIQ * 43 / 100));
        others.withdraw(START - 1_540, START + 1_540, uint128(LIQ * 10 / 100));
        others.withdraw(START - 800, START + 800, uint128(LIQ * 22 / 100));
        others.withdraw(START - 510, START + 510, uint128(LIQ * 25 / 100));
        if (rest != 0) others.provide(START - 15_440, START + 15_440, rest);
    }

    // --- 2. the clock --------------------------------------------------------------------------------------

    /// The bell rings at 16:00 and the attestor misses it. MarketClock's old answer still says "regular session" for up to
    /// 30 minutes, but it also named the bell, and past that nothing fills.
    function test_FIXED_regularOnlyAfterTheBell() public {
        uint256 bell = block.timestamp + 1 minutes;
        clock.attest(address(stock), IMarketClock.Regime.MARKET, 20_000_000, uint64(bell), false, 0);
        address b = makeAddr("b");
        usdg.mint(b, 500 * USD);
        vm.startPrank(b);
        usdg.approve(address(orders), 500 * USD);
        uint256 id = orders.place(0, 500 * USD, 50, true, uint40(block.timestamp + 1 days));
        vm.stopPrank();
        vm.warp(bell - 1);
        assertEq(uint8(orders.check(id)), uint8(ReopenOrders.Verdict.READY));
        vm.warp(bell);
        assertEq(uint8(orders.check(id)), uint8(ReopenOrders.Verdict.CLOCK_NOT_WATCHING));
    }

    /// Rule 3: the blackout starts when the attestor next writes, not when the action is applied.
    function test_KNOWN_corporateActionIsNotSeenUntilTheNextAttestation() public {
        uint256[] memory ids = _buyers(1, 50);
        raw.bump(); // applied now
        _next(4 minutes);
        assertEq(uint8(orders.check(ids[0])), uint8(ReopenOrders.Verdict.READY));
        orders.fill(ids[0]);
        ids = _buyers(1, 50);
        _open(); // the attestor writes, and only now
        assertEq(uint8(orders.check(ids[0])), uint8(ReopenOrders.Verdict.CORPORATE_ACTION));
    }

    // --- 3. allowances -------------------------------------------------------------------------------------

    /// Setting the allowance to zero pauses orders; it does not end them. An approval meant for a new order brings the
    /// old one back, and whoever calls `fill` picks which of the two spends it.
    function test_KNOWN_aNewApprovalRevivesAnOldOrder() public {
        address b = makeAddr("b");
        usdg.mint(b, 1_000 * USD);
        vm.startPrank(b);
        uint256 old = orders.place(0, 1_000 * USD, 100, false, uint40(block.timestamp + 30 days));
        usdg.approve(address(orders), 1_000 * USD);
        usdg.approve(address(orders), 0); // "stopped"
        vm.stopPrank();
        _next(10 days);
        _open();
        vm.startPrank(b);
        usdg.approve(address(orders), 1_000 * USD);
        uint256 wanted = orders.place(0, 1_000 * USD, 10, false, uint40(block.timestamp + 1 days));
        vm.stopPrank();
        vm.prank(address(0xBAD));
        orders.fill(old);
        assertEq(uint8(orders.orderOf(old).status), uint8(ReopenOrders.Status.FILLED));
        assertEq(uint8(orders.check(wanted)), uint8(ReopenOrders.Verdict.NOT_FUNDED));
    }

    // --- 4. smaller things the notes claim -----------------------------------------------------------------

    /// @dev Through an external call, because forge rewrites `new` in tests (see ReopenOrders.t.sol).
    function deploy(address p) external returns (address) {
        return address(new ReopenOrders(clock, IV3Factory(address(factory)), USD, _market(p)));
    }

    /// The factory is named by whoever deploys, not by the pool, so a made-up pair cannot vouch for itself.
    function test_FIXED_aMadeUpFactoryVouchesForAMadeUpPool() public {
        MockV3Factory f = new MockV3Factory();
        MockV3Pool p = new MockV3Pool(address(f), address(usdg), address(stock));
        f.set(address(usdg), address(stock), 500, address(p));
        vm.expectRevert(ReopenOrders.BadMarket.selector);
        this.deploy(address(p));
        assertGt(this.deploy(address(pool)).code.length, 0, "the real pool passes");
    }

    /// Rule 5 needs two minutes of price history; a pool that has none cannot be wired in.
    function test_FIXED_aPoolWithoutHistoryIsNotAccepted() public {
        SimV3Pool fresh = new SimV3Pool(address(factory), address(usdg), address(stock), START);
        factory.set(address(usdg), address(stock), 500, address(fresh));
        vm.expectRevert(bytes("OLD"));
        this.deploy(address(fresh));
    }

    /// The first version rounded twice and let a buyer pay one wei past the limit with these numbers.
    function test_FIXED_noRoundingPastTheLimit() public {
        MockV3Pool p = new MockV3Pool(address(factory), address(usdg), address(stock));
        factory.set(address(usdg), address(stock), 500, address(p));
        ReopenOrders o = new ReopenOrders(clock, IV3Factory(address(factory)), 1_000 * USD, _market(address(p)));
        uint256 out = 6_990_478_660_929_444_601;
        stock.mint(address(p), out + 1);
        feed.set(14_234_002_046, block.timestamp);
        usdg.mint(address(this), 1_000 * USD);
        usdg.approve(address(o), 1_000 * USD);
        uint256 id = o.place(0, 1_000 * USD, 50, false, uint40(block.timestamp + 1));
        p.setOut(out);
        vm.expectRevert(abi.encodeWithSelector(ReopenOrders.TooDear.selector, out, out + 1));
        o.fill(id);
        p.setOut(out + 1);
        o.fill(id);
        assertLe(1_000 * USD * 1e20 * 10_000, (out + 1) * 14_234_002_046 * 10_050);
    }

    /// The quote coin counts as a dollar. Slightly weak, it is spent inside the limit; the buyer gets fair value for it.
    function test_KNOWN_aWeakDollarCoinIsSpentInsideTheLimit() public {
        others.buyTo(START - 80); // the coin at about $0.992, the pool priced correctly
        _next(10 minutes);
        _open();
        uint256[] memory ids = _buyers(1, 100);
        orders.fill(ids[0]);
        assertGt(_overpaid(ids[0]), 8 * USD);
        assertLe(_overpaid(ids[0]), 10 * USD);
    }

    // --- attacks that failed -------------------------------------------------------------------------------

    /// The pool is locked while it swaps, so a fill cannot be nested in the attacker's own trade.
    function test_HELD_fillInsideTheAttackersOwnSwap() public {
        uint256[] memory ids = _buyers(1, 100);
        Nester n = new Nester(pool, orders, usdg, ids[0]);
        usdg.mint(address(n), 1_000 * USD);
        n.go(math.sqrtAt(START - 1000));
        assertEq(n.why(), "LOK");
        assertEq(uint8(orders.orderOf(ids[0]).status), uint8(ReopenOrders.Status.OPEN));
    }

    /// Making the price look pushed up by crashing it for a second first. It works, for two minutes at a time, and
    /// costs the pool fee on everything sold and bought back.
    function test_HELD_blockingFillsIsNotCheap() public {
        uint256[] memory ids = _buyers(1, 50);
        stock.mint(address(attacker), 10_000e18);
        usdg.mint(address(attacker), 1_000 * USD);
        uint256 before = _wealth();
        attacker.sellTo(START + 1_400);
        console2.log("sold, dollars", usdg.balanceOf(address(attacker)) / USD - 1_000);
        _next(1);
        attacker.buyTo(START);
        assertEq(uint8(orders.check(ids[0])), uint8(ReopenOrders.Verdict.PRICE_PUSHED_UP));
        uint256 cost = before - _wealth();
        console2.log("cost of the blockade, dollars e6", cost);
        _next(119);
        assertEq(uint8(orders.check(ids[0])), uint8(ReopenOrders.Verdict.PRICE_PUSHED_UP));
        _next(1);
        assertEq(uint8(orders.check(ids[0])), uint8(ReopenOrders.Verdict.READY));
        assertGt(cost, 100 * USD);
    }

    /// A stale high feed with the pool already lower: rule 8 stops the buyer being used to lift it, unless the attacker
    /// first holds the pool up again.
    function test_HELD_laggingFeedAfterAFall() public {
        uint256[] memory ids = _buyers(1, 100);
        stock.mint(address(others), 1e24);
        others.sellTo(START + 250); // the stock fell 2.5%, the pool followed, the feed has not
        _next(10 minutes);
        vm.expectPartialRevert(ReopenOrders.TooCheap.selector);
        orders.fill(ids[0]);
    }

    /// The largest numbers the constructor permits do not overflow.
    function test_HELD_extremes() public {
        feed.setDecimals(18);
        MockV3Pool p = new MockV3Pool(address(factory), address(usdg), address(stock));
        factory.set(address(usdg), address(stock), 500, address(p));
        uint256 max = type(uint96).max;
        ReopenOrders o = new ReopenOrders(clock, IV3Factory(address(factory)), max, _market(address(p)));
        usdg.mint(address(this), max * 4);
        usdg.approve(address(o), type(uint256).max);
        int256[3] memory answers = [int256(1), 1e18, 1e60];
        for (uint256 i; i < 3; ++i) {
            feed.set(answers[i], block.timestamp + 1 days); // and from the future: read as just updated
            uint256 id = o.place(0, max, 100, false, uint40(block.timestamp + 1));
            uint256 fair = max * 1e30 / uint256(answers[i]);
            stock.mint(address(p), fair + 1);
            p.setOut(fair == 0 ? 1 : fair);
            if (fair == 0) vm.expectPartialRevert(ReopenOrders.TooCheap.selector);
            o.fill(id);
        }
    }
}

contract Nester {
    IPool pool;
    ReopenOrders orders;
    IERC20 quote;
    uint256 id;
    string public why;

    constructor(IPool p, ReopenOrders o, IERC20 q, uint256 i) { (pool, orders, quote, id) = (p, o, q, i); }

    function go(uint160 limit) external { pool.swap(address(this), true, 1_000e6, limit, ""); }

    function uniswapV3SwapCallback(int256 a, int256, bytes calldata) external {
        try orders.fill(id) {} catch Error(string memory w) { why = w; } catch { why = "other"; }
        quote.transfer(msg.sender, uint256(a));
    }
}
