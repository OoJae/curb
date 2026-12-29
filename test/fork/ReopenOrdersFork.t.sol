// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test, console2} from "forge-std/Test.sol";
import {ReopenOrders, IPriceFeed, IV3Factory, IV3Pool} from "../../src/ReopenOrders.sol";
import {ReopenOrdersMarkets} from "../../script/DeployReopenOrders.s.sol";
import {IMarketClock} from "../../src/interfaces/IMarketClock.sol";
import {IERC20} from "../../src/interfaces/IERC20.sol";

/// ReopenOrders on a fork of X Layer: the five live Uniswap v3 pools, the live Chainlink feeds and the live dollar
/// coins, wired exactly as script/DeployReopenOrders.s.sol wires them. Only MarketClock and the feed's timestamp are
/// driven, so each scenario is the same whatever hour the fork is taken; prices and liquidity are the chain's own.
contract ReopenOrdersForkTest is Test, ReopenOrdersMarkets {
    ReopenOrders orders;
    address buyer = makeAddr("buyer");
    address attacker = makeAddr("attacker");
    uint256 constant USD = 1e6;

    function setUp() public {
        // FORK_BLOCK pins the block, so a second run reads from forge's cache instead of the RPC.
        uint256 at = vm.envOr("FORK_BLOCK", uint256(0));
        string memory rpc = vm.envOr("FORK_RPC", string("xlayer"));
        at == 0 ? vm.createSelectFork(rpc) : vm.createSelectFork(rpc, at);
        orders = new ReopenOrders(IMarketClock(CLOCK), IV3Factory(FACTORY), 1_000 * USD, markets());
        for (uint256 i; i < orders.marketCount(); ++i) {
            address quote = orders.marketOf(i).quote;
            deal(quote, buyer, 10_000 * USD);
            vm.prank(buyer);
            IERC20(quote).approve(address(orders), type(uint256).max);
        }
    }

    function _clock(address w, IMarketClock.Regime r, uint128 cap) internal {
        vm.mockCall(CLOCK, abi.encodeCall(IMarketClock.regime, (w)), abi.encode(r));
        vm.mockCall(CLOCK, abi.encodeCall(IMarketClock.primaryCapNow, (w)), abi.encode(cap));
        vm.mockCall(CLOCK, abi.encodeCall(IMarketClock.isInMultiplierBlackout, (w)), abi.encode(false));
        vm.mockCall(CLOCK, abi.encodeCall(IMarketClock.stateOf, (w)), abi.encode(IMarketClock.State(r, cap, 0, uint64(block.timestamp), 0, false)));
    }

    function _feed(address feed, int256 answer, uint256 age) internal {
        uint256 t = block.timestamp - age;
        vm.mockCall(feed, abi.encodeWithSelector(IPriceFeed.latestRoundData.selector), abi.encode(uint80(1), answer, t, t, uint80(1)));
    }

    /// The pool's own price, in the feed's units, read by asking the pool's square-root price.
    function _spot(ReopenOrders.Market memory m) internal view returns (uint256) {
        (uint160 s,,,,,,) = IV3Pool(m.pool).slot0();
        uint256 r = uint256(s) * uint256(s) >> 96; // token1 per token0, Q96
        // dollars (6 dp) per token (18 dp), as 8 decimals
        return m.wrapperIsToken0 ? (r * 1e20) >> 96 : (1e20 << 96) / r;
    }

    function _place(uint8 i, uint256 amount, uint16 bps) internal returns (uint256) {
        vm.prank(buyer);
        return orders.place(i, amount, bps, false, uint40(block.timestamp + 7 days));
    }

    /// $1,000 in each live pool: refused while shut, filled when open, inside the limit, nothing left behind.
    function test_everyMarketFillsAtTheReopen() public {
        for (uint8 i; i < orders.marketCount(); ++i) {
            ReopenOrders.Market memory m = orders.marketOf(i);
            int256 price = int256(_spot(m));
            uint256 id = _place(i, 1_000 * USD, 50);

            _clock(m.wrapper, IMarketClock.Regime.CLOSED, 0);
            _feed(m.feed, price, 40 hours);
            vm.expectRevert(abi.encodeWithSelector(ReopenOrders.CannotFill.selector, ReopenOrders.Verdict.MARKET_SHUT));
            orders.fill(id);

            _clock(m.wrapper, IMarketClock.Regime.OVERNIGHT, 1_000_000);
            vm.expectRevert(abi.encodeWithSelector(ReopenOrders.CannotFill.selector, ReopenOrders.Verdict.FEED_STALE));
            orders.fill(id);

            _feed(m.feed, price, 60);
            uint256 cash = IERC20(m.quote).balanceOf(buyer);
            uint256 g = gasleft();
            vm.prank(attacker);
            uint256 got = orders.fill(id);
            g -= gasleft();

            assertEq(cash - IERC20(m.quote).balanceOf(buyer), 1_000 * USD);
            assertEq(IERC20(m.wrapper).balanceOf(buyer), got);
            assertEq(IERC20(m.quote).balanceOf(address(orders)) + IERC20(m.wrapper).balanceOf(address(orders)), 0);
            uint256 paid = 1_000 * USD * 1e20 / got; // dollars per token, 8 decimals
            assertLe(paid, uint256(price) * 10_050 / 10_000);
            console2.log("market, cost over the market price in 0.001%, gas", i, (paid - uint256(price)) * 100_000 / uint256(price), g);
        }
    }

    /// The token's weekend premium: the pool asks 2.1% more than the feed. A 0.5% order waits, and the same order
    /// fills once the feed catches up.
    function test_aWeekendPremiumIsNotPaid() public {
        ReopenOrders.Market memory m = orders.marketOf(0);
        uint256 spot = _spot(m);
        uint256 id = _place(0, 500 * USD, 50);
        _clock(m.wrapper, IMarketClock.Regime.OVERNIGHT, 1_000_000);
        _feed(m.feed, int256(spot * 1000 / 1021), 60);
        vm.expectPartialRevert(ReopenOrders.TooDear.selector);
        orders.fill(id);
        assertEq(IERC20(m.wrapper).balanceOf(buyer), 0);
        _feed(m.feed, int256(spot), 60);
        orders.fill(id);
    }

    /// The attack rule 5 exists for: push the price up, fill the victim's order, sell back, all in one transaction.
    /// The attacker has 100 times the order and the buyer allows the full 1%.
    function test_pushingThePriceUpFirstIsRefused_everyMarket() public {
        for (uint8 i; i < orders.marketCount(); ++i) {
            ReopenOrders.Market memory m = orders.marketOf(i);
            _clock(m.wrapper, IMarketClock.Regime.MARKET, 20_000_000);
            _feed(m.feed, int256(_spot(m)), 60);
            uint256 id = _place(i, 1_000 * USD, 100);
            Pusher p = new Pusher();
            deal(m.quote, address(p), 100_000 * USD);
            p.push(m, 100_000 * USD);
            assertEq(uint8(orders.check(id)), uint8(ReopenOrders.Verdict.PRICE_PUSHED_UP));
            vm.expectRevert(abi.encodeWithSelector(ReopenOrders.CannotFill.selector, ReopenOrders.Verdict.PRICE_PUSHED_UP));
            orders.fill(id);
        }
    }

    /// The live MarketClock and feeds, unmocked: whatever the hour, `check` answers and `fill` agrees with it.
    function test_liveStateAnswers() public {
        for (uint8 i; i < orders.marketCount(); ++i) {
            uint256 id = _place(i, 100 * USD, 100);
            ReopenOrders.Verdict v = orders.check(id);
            console2.log("market, live verdict", i, uint8(v));
            if (v == ReopenOrders.Verdict.READY) {
                // Every check passes; only the price can still say no.
                try orders.fill(id) returns (uint256 got) {
                    assertEq(IERC20(orders.marketOf(i).wrapper).balanceOf(buyer), got);
                } catch (bytes memory e) {
                    assertTrue(bytes4(e) == ReopenOrders.TooDear.selector || bytes4(e) == ReopenOrders.MovedThePool.selector);
                    console2.log("ready, but the price is past 1%");
                }
            } else {
                vm.expectRevert(abi.encodeWithSelector(ReopenOrders.CannotFill.selector, v));
                orders.fill(id);
            }
        }
    }
}

/// Buys the stock token straight from the pool, as an attacker's contract would.
contract Pusher {
    address quote;

    function push(ReopenOrders.Market memory m, uint256 amount) external {
        quote = m.quote;
        bool z = !m.wrapperIsToken0;
        IV3Pool(m.pool).swap(address(this), z, int256(amount), z ? 4_295_128_740 : 1_461_446_703_485_210_103_287_273_052_203_988_822_378_723_970_341, "");
    }

    function uniswapV3SwapCallback(int256 a, int256 b, bytes calldata) external {
        IERC20(quote).transfer(msg.sender, uint256(a > 0 ? a : b));
    }
}
