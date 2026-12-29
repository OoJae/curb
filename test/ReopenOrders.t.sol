// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {ReopenOrders, IV3Factory} from "../src/ReopenOrders.sol";
import {IMarketClock} from "../src/interfaces/IMarketClock.sol";
import {MockClock} from "./mocks/MockClock.sol";
import {MockERC20} from "./mocks/MockERC20.sol";
import {MockFeed, MockV3Factory, MockV3Pool} from "./mocks/MockV3Pool.sol";

/// Two markets, one with the stock token as the pool's token1 (like NVDA) and one as token0 (like QQQ), so every
/// rule that depends on the pool's direction is tested both ways.
contract ReopenOrdersTest is Test {
    uint256 constant T0 = 1_798_540_000;
    int256 constant PRICE = 142.34e8;
    uint256 constant USD = 1e6;

    MockClock clock;
    MockV3Factory factory;
    MockERC20 usdg;
    MockERC20[2] stock;
    MockFeed[2] feed;
    MockV3Pool[2] pool;
    ReopenOrders orders;

    address buyer = makeAddr("buyer");
    address anyone = makeAddr("anyone");

    function setUp() public {
        vm.warp(T0);
        clock = new MockClock();
        factory = new MockV3Factory();
        usdg = new MockERC20("USDG", "USDG", 6);
        for (uint8 i; i < 2; ++i) {
            stock[i] = new MockERC20("Stock", "wX", 18);
            feed[i] = new MockFeed();
            (address t0, address t1) = i == 0 ? (address(usdg), address(stock[i])) : (address(stock[i]), address(usdg));
            pool[i] = new MockV3Pool(address(factory), t0, t1);
            factory.set(t0, t1, 500, address(pool[i]));
            stock[i].mint(address(pool[i]), 1e30);
            usdg.mint(address(pool[i]), 1_000_000 * USD);
            pool[i].setTicks(1000, 1000);
        }
        orders = new ReopenOrders(clock, IV3Factory(address(factory)), 1_000 * USD, _markets());
        usdg.mint(buyer, 10_000 * USD);
        vm.prank(buyer);
        usdg.approve(address(orders), 1_000 * USD);
        for (uint8 i; i < 2; ++i) _open(i);
    }

    function _markets() internal view returns (ReopenOrders.Market[] memory m) {
        m = new ReopenOrders.Market[](2);
        m[0] = ReopenOrders.Market(address(stock[0]), address(usdg), address(pool[0]), address(feed[0]), false);
        m[1] = ReopenOrders.Market(address(stock[1]), address(usdg), address(pool[1]), address(feed[1]), true);
    }

    function _open(uint8 i) internal {
        clock.set(address(stock[i]), IMarketClock.Regime.MARKET, 20_000_000);
        feed[i].set(PRICE, block.timestamp - 30);
        pool[i].setOut(_tokens(500 * USD, 10)); // 0.10% above the feed
    }

    /// Tokens that `amount` dollars buy at the feed price plus `bps`.
    function _tokens(uint256 amount, int256 bps) internal pure returns (uint256) {
        return amount * 1e20 * 10_000 / (uint256(PRICE) * uint256(10_000 + bps));
    }

    function _place(uint8 market) internal returns (uint256) {
        vm.prank(buyer);
        return orders.place(market, 500 * USD, 50, false, uint40(block.timestamp + 7 days));
    }

    function _expect(ReopenOrders.Verdict v, uint256 id) internal {
        assertEq(uint8(orders.check(id)), uint8(v), "check");
        vm.expectRevert(abi.encodeWithSelector(ReopenOrders.CannotFill.selector, v));
        orders.fill(id);
    }

    // --- the point of it -----------------------------------------------------------------------------------

    function test_waitsThroughTheClosureThenFills() public {
        for (uint8 i; i < 2; ++i) {
            clock.set(address(stock[i]), IMarketClock.Regime.CLOSED, 0);
            uint256 id = _place(i);
            _expect(ReopenOrders.Verdict.MARKET_SHUT, id);

            vm.warp(block.timestamp + 48 hours);
            clock.set(address(stock[i]), IMarketClock.Regime.OVERNIGHT, 1);
            _expect(ReopenOrders.Verdict.FEED_STALE, id); // open, but the feed still shows Friday

            _open(i);
            uint256 cash = usdg.balanceOf(buyer);
            uint256 poolCash = usdg.balanceOf(address(pool[i]));
            vm.expectEmit(address(orders));
            emit ReopenOrders.Filled(id, buyer, anyone, 500 * USD, _tokens(500 * USD, 10), uint256(PRICE));
            vm.prank(anyone);
            uint256 got = orders.fill(id);

            assertEq(got, _tokens(500 * USD, 10));
            assertEq(stock[i].balanceOf(buyer), got, "tokens go to the buyer");
            assertEq(stock[i].balanceOf(anyone), 0, "and none to the caller");
            assertEq(cash - usdg.balanceOf(buyer), 500 * USD);
            assertEq(usdg.balanceOf(address(pool[i])) - poolCash, 500 * USD);
            _holdsNothing();
            _expect(ReopenOrders.Verdict.NOT_OPEN, id); // once only
        }
    }

    function _holdsNothing() internal view {
        assertEq(usdg.balanceOf(address(orders)), 0);
        assertEq(stock[0].balanceOf(address(orders)), 0);
        assertEq(stock[1].balanceOf(address(orders)), 0);
    }

    // --- each rule -----------------------------------------------------------------------------------------

    function test_clockRules() public {
        uint256 id = _place(0);
        address w = address(stock[0]);
        clock.set(w, IMarketClock.Regime.UNKNOWN, 20_000_000);
        _expect(ReopenOrders.Verdict.CLOCK_NOT_WATCHING, id);
        clock.set(w, IMarketClock.Regime.MARKET, 0); // an open label with no capacity is shut
        _expect(ReopenOrders.Verdict.MARKET_SHUT, id);
        clock.set(w, IMarketClock.Regime.MARKET, 1);
        clock.setHalted(w, true);
        _expect(ReopenOrders.Verdict.MARKET_SHUT, id);
        clock.setHalted(w, false);
        clock.setBlackout(w, true);
        _expect(ReopenOrders.Verdict.CORPORATE_ACTION, id);
        clock.setBlackout(w, false);
        assertEq(uint8(orders.check(id)), uint8(ReopenOrders.Verdict.READY));
    }

    function test_regularOnlyWaitsForTheRegularSession() public {
        vm.prank(buyer);
        uint256 id = orders.place(0, 500 * USD, 50, true, uint40(T0 + 1 days));
        clock.set(address(stock[0]), IMarketClock.Regime.OVERNIGHT, 1);
        _expect(ReopenOrders.Verdict.NOT_REGULAR_SESSION, id);
        clock.set(address(stock[0]), IMarketClock.Regime.EXTENDED, 1);
        _expect(ReopenOrders.Verdict.NOT_REGULAR_SESSION, id);
        clock.set(address(stock[0]), IMarketClock.Regime.MARKET, 1);
        orders.fill(id);
    }

    /// MarketClock names the next bell. Once it has rung, an attestation from before it is about a session that is over.
    function test_theNextBellEndsTheAttestation() public {
        uint256 id = _place(0);
        clock.setNextTransition(address(stock[0]), uint64(block.timestamp));
        _expect(ReopenOrders.Verdict.CLOCK_NOT_WATCHING, id);
        clock.setNextTransition(address(stock[0]), uint64(block.timestamp + 1));
        orders.fill(id);
    }

    /// Rule 6: the price must still be near its averages after the order's own swap.
    function test_aThinPoolIsRefused_bothDirections() public {
        int24[2] memory dearer = [int24(-1), int24(1)];
        for (uint8 i; i < 2; ++i) {
            uint256 id = _place(i);
            pool[i].setTickAfterSwap(1000 + 31 * dearer[i]);
            vm.expectRevert(ReopenOrders.MovedThePool.selector);
            orders.fill(id);
            assertEq(uint8(orders.orderOf(id).status), uint8(ReopenOrders.Status.OPEN));
            pool[i].setTicks(1000, 1000);
            pool[i].setTickAfterSwap(1000 + 30 * dearer[i]);
            orders.fill(id);
        }
    }

    function test_feedAge() public {
        uint256 id = _place(0);
        feed[0].set(PRICE, block.timestamp - 1 hours - 1);
        _expect(ReopenOrders.Verdict.FEED_STALE, id);
        feed[0].set(0, block.timestamp);
        _expect(ReopenOrders.Verdict.FEED_STALE, id);
        feed[0].set(-1, block.timestamp);
        _expect(ReopenOrders.Verdict.FEED_STALE, id);
        feed[0].set(PRICE, block.timestamp - 1 hours);
        orders.fill(id);
    }

    /// Dearer means a lower tick when the stock is token1 and a higher one when it is token0.
    function test_aPriceJustPushedUpWaits_bothDirections() public {
        int24[2] memory dearer = [int24(-1), int24(1)];
        for (uint8 i; i < 2; ++i) {
            uint256 id = _place(i);
            pool[i].setTicks(1000 + 11 * dearer[i], 1000);
            _expect(ReopenOrders.Verdict.PRICE_PUSHED_UP, id);
            pool[i].setTicks(1000 + 10 * dearer[i], 1000);
            assertEq(uint8(orders.check(id)), uint8(ReopenOrders.Verdict.READY), "10 ticks is allowed");
            pool[i].setTicks(1000 - 500 * dearer[i], 1000);
            assertEq(uint8(orders.check(id)), uint8(ReopenOrders.Verdict.READY), "cheaper is not a push");
        }
    }

    function test_limitIsAllIn() public {
        uint256 id = _place(0);
        pool[0].setOut(_tokens(500 * USD, 51));
        vm.expectPartialRevert(ReopenOrders.TooDear.selector);
        orders.fill(id);
        assertEq(uint8(orders.orderOf(id).status), uint8(ReopenOrders.Status.OPEN), "still open after a miss");
        assertEq(usdg.balanceOf(buyer), 10_000 * USD, "and nothing spent");
        pool[0].setOut(_tokens(500 * USD, 49));
        orders.fill(id);
    }

    function test_aTokenFarBelowTheMarketIsNotBought() public {
        uint256 id = _place(0);
        pool[0].setOut(_tokens(500 * USD, -201));
        vm.expectPartialRevert(ReopenOrders.TooCheap.selector);
        orders.fill(id);
        pool[0].setOut(_tokens(500 * USD, -199));
        orders.fill(id);
    }

    function test_expiry() public {
        uint256 id = _place(0);
        vm.warp(T0 + 7 days);
        _open(0);
        assertEq(uint8(orders.check(id)), uint8(ReopenOrders.Verdict.READY));
        vm.warp(T0 + 7 days + 1);
        _open(0);
        _expect(ReopenOrders.Verdict.EXPIRED, id);
        vm.prank(buyer);
        orders.cancel(id); // tidy up is still allowed
    }

    function test_unfundedWaitsAndStaysOpen() public {
        uint256 id = _place(0);
        vm.prank(buyer);
        usdg.approve(address(orders), 500 * USD - 1);
        _expect(ReopenOrders.Verdict.NOT_FUNDED, id);
        vm.startPrank(buyer);
        usdg.approve(address(orders), 500 * USD);
        usdg.transfer(anyone, 9_500 * USD + 1);
        vm.stopPrank();
        _expect(ReopenOrders.Verdict.NOT_FUNDED, id);
        usdg.mint(buyer, 1);
        orders.fill(id);
        assertEq(usdg.balanceOf(buyer), 0);
    }

    // --- placing and cancelling ----------------------------------------------------------------------------

    function test_placeBounds() public {
        uint40 d = uint40(T0 + 1 days);
        vm.startPrank(buyer);
        vm.expectRevert(ReopenOrders.BadMarket.selector);
        orders.place(2, 500 * USD, 50, false, d);
        vm.expectRevert(ReopenOrders.BadAmount.selector);
        orders.place(0, USD - 1, 50, false, d);
        vm.expectRevert(ReopenOrders.BadAmount.selector);
        orders.place(0, 1_000 * USD + 1, 50, false, d);
        vm.expectRevert(ReopenOrders.BadPremium.selector);
        orders.place(0, 500 * USD, 101, false, d);
        vm.expectRevert(ReopenOrders.BadDeadline.selector);
        orders.place(0, 500 * USD, 50, false, uint40(T0));
        vm.expectRevert(ReopenOrders.BadDeadline.selector);
        orders.place(0, 500 * USD, 50, false, uint40(T0 + 30 days + 1));
        assertEq(orders.place(0, USD, 0, false, uint40(T0 + 30 days)), 0);
        assertEq(orders.place(1, 1_000 * USD, 100, true, d), 1);
        vm.stopPrank();

        uint256[] memory ids = orders.idsOf(buyer);
        assertEq(ids.length, 2);
        ReopenOrders.Order memory o = orders.orderOf(1);
        assertEq(o.buyer, buyer);
        assertEq(o.amountIn, 1_000 * USD);
        assertEq(o.maxPremiumBps, 100);
        assertEq(o.market, 1);
        assertTrue(o.regularOnly);
        assertEq(o.placedAt, T0);
        assertEq(orders.orderCount(), 2);
        assertEq(orders.marketCount(), 2);
        assertEq(orders.marketOf(1).wrapper, address(stock[1]));
    }

    function test_onlyTheBuyerCancels() public {
        uint256 id = _place(0);
        vm.prank(anyone);
        vm.expectRevert(ReopenOrders.NotBuyer.selector);
        orders.cancel(id);
        vm.startPrank(buyer);
        orders.cancel(id);
        vm.expectRevert(ReopenOrders.OrderNotOpen.selector);
        orders.cancel(id);
        vm.expectRevert(ReopenOrders.OrderNotOpen.selector);
        orders.cancel(99);
        vm.stopPrank();
        _expect(ReopenOrders.Verdict.NOT_OPEN, id);
        _expect(ReopenOrders.Verdict.NOT_OPEN, 99);
    }

    // --- a hostile pool or caller --------------------------------------------------------------------------

    function test_nobodyCanCallTheCallback() public {
        _place(0);
        vm.prank(anyone);
        vm.expectRevert(ReopenOrders.UnexpectedCallback.selector);
        orders.uniswapV3SwapCallback(int256(500 * USD), 0, "");
        // the real pool, outside a fill
        vm.prank(address(pool[0]));
        vm.expectRevert(ReopenOrders.UnexpectedCallback.selector);
        orders.uniswapV3SwapCallback(int256(500 * USD), 0, "");
    }

    /// Mid-fill, only the pool being used is answered: the first pool makes a stranger call back while it swaps.
    function test_aStrangerCannotAnswerMidFill() public {
        uint256 id = _place(0);
        CallbackPoser poser = new CallbackPoser(address(orders));
        pool[0].setReenterVia(address(poser), abi.encodeCall(poser.pose, (int256(500 * USD))));
        orders.fill(id);
        (bool ok, bytes memory ret) = abi.decode(pool[0].reenterResult(), (bool, bytes));
        assertFalse(ok);
        assertEq(bytes4(ret), ReopenOrders.UnexpectedCallback.selector);
        assertEq(usdg.balanceOf(buyer), 9_500 * USD, "charged once");
    }

    function test_reentryIsRefused() public {
        uint256 a = _place(0);
        uint256 b = _place(1);
        pool[0].setReenter(abi.encodeCall(orders.fill, (b)));
        orders.fill(a);
        (bool ok, bytes memory ret) = abi.decode(pool[0].reenterResult(), (bool, bytes));
        assertFalse(ok);
        assertEq(bytes4(ret), ReopenOrders.Busy.selector);
        assertEq(uint8(orders.orderOf(b).status), uint8(ReopenOrders.Status.OPEN));
        orders.fill(b); // and the lock is released
    }

    function _bad(uint256 id, MockV3Pool.Mode mode, bytes4 want) internal {
        pool[0].setMode(mode);
        vm.expectPartialRevert(want);
        orders.fill(id);
        assertEq(usdg.balanceOf(buyer), 10_000 * USD, "nothing spent");
        assertEq(stock[0].balanceOf(buyer), 0, "nothing received");
    }

    function test_aMisbehavingPoolMovesNothing() public {
        uint256 id = _place(0);
        _bad(id, MockV3Pool.Mode.PARTIAL, ReopenOrders.PoolRanOut.selector);
        _bad(id, MockV3Pool.Mode.ASK_MORE, ReopenOrders.PoolRanOut.selector);
        _bad(id, MockV3Pool.Mode.NO_CALLBACK, bytes4(keccak256("Error(string)"))); // the pool's own check
        // The buyer's allowance would cover a second payment; the contract refuses it anyway.
        assertGe(usdg.allowance(buyer, address(orders)), 1_000 * USD);
        _bad(id, MockV3Pool.Mode.TWICE, ReopenOrders.UnexpectedCallback.selector);
        pool[0].setMode(MockV3Pool.Mode.HONEST);
        orders.fill(id);
    }

    function test_frozenOrFalseReturningTokensMoveNothing() public {
        uint256 id = _place(0);
        usdg.freeze(buyer);
        vm.expectRevert();
        orders.fill(id);
        usdg.unfreeze(buyer);
        usdg.setReturnFalse(true);
        vm.expectRevert();
        orders.fill(id);
        usdg.setReturnFalse(false);
        orders.fill(id);
    }

    // --- deployment ----------------------------------------------------------------------------------------

    function deploy(IMarketClock c, uint256 max, ReopenOrders.Market[] memory m) external returns (address) {
        return address(new ReopenOrders(c, IV3Factory(address(factory)), max, m));
    }

    /// The selector a deployment reverts with, or 0 if it succeeds. Through an external call, because forge rewrites
    /// `new` in tests and a revert from the rewritten form ends the test instead of reaching a catch or expectRevert.
    function _deploy(IMarketClock c, uint256 max, ReopenOrders.Market[] memory m) internal returns (bytes4) {
        try this.deploy(c, max, m) returns (address at) {
            assertGt(at.code.length, 0);
            return bytes4(0);
        } catch (bytes memory e) {
            return bytes4(e);
        }
    }

    function test_constructorRefusesWrongWiring() public {
        bytes4 bad = ReopenOrders.BadMarket.selector;
        assertEq(_deploy(clock, USD, _markets()), bytes4(0), "the right wiring deploys");
        assertEq(_deploy(IMarketClock(address(0)), USD, _markets()), ReopenOrders.ZeroAddress.selector);
        assertEq(_deploy(clock, USD - 1, _markets()), ReopenOrders.BadAmount.selector);
        assertEq(_deploy(clock, uint256(type(uint96).max) + 1, _markets()), ReopenOrders.BadAmount.selector);
        assertEq(_deploy(clock, USD, new ReopenOrders.Market[](0)), bad);
        assertEq(_deploy(clock, USD, new ReopenOrders.Market[](256)), bad);

        ReopenOrders.Market[] memory m = _markets();
        m[0].wrapperIsToken0 = true;
        assertEq(_deploy(clock, USD, m), bad, "wrong side");
        m = _markets();
        m[0].pool = address(pool[1]);
        assertEq(_deploy(clock, USD, m), bad, "another stock's pool");
        m = _markets();
        m[0].pool = address(new MockV3Pool(address(factory), address(usdg), address(stock[0])));
        assertEq(_deploy(clock, USD, m), bad, "a pool the factory did not make");
        pool[0].setNoHistory(true);
        assertTrue(_deploy(clock, USD, _markets()) != bytes4(0), "no price history");
        pool[0].setNoHistory(false);
        usdg.setDecimals(18);
        assertEq(_deploy(clock, USD, _markets()), bad, "quote decimals");
        usdg.setDecimals(6);
        stock[1].setDecimals(8);
        assertEq(_deploy(clock, USD, _markets()), bad, "stock decimals");
        stock[1].setDecimals(18);
        feed[0].setDecimals(19);
        assertEq(_deploy(clock, USD, _markets()), bad, "feed decimals");
    }

    // --- any inputs ----------------------------------------------------------------------------------------

    /// Whatever the amount, limit, feed price and pool payout: a fill that succeeds never costs the buyer more than
    /// the feed price plus the limit, and one that is inside the limit by a hair succeeds.
    function testFuzz_neverPastTheLimit(uint256 amount, uint16 bps, uint256 price, uint256 out, uint8 which) public {
        uint8 i = which % 2;
        amount = bound(amount, USD, 1_000 * USD);
        bps = uint16(bound(bps, 0, 100));
        price = bound(price, 1e8, 100_000e8);
        uint256 fair = amount * 1e20 / price;
        out = bound(out, fair * 90 / 100, fair * 110 / 100);
        feed[i].set(int256(price), block.timestamp);
        pool[i].setOut(out);
        vm.prank(buyer);
        uint256 id = orders.place(i, amount, bps, false, uint40(block.timestamp + 1));

        try orders.fill(id) returns (uint256 got) {
            assertEq(got, out);
            // dollars paid per token <= price * (1 + bps), cross-multiplied: no rounding in the check itself
            assertLe(amount * 1e20 * 10_000, got * price * (10_000 + bps), "never past the limit");
            assertGe(amount * 1e20 * 10_000, got * price * 9_800, "never far below the market");
        } catch (bytes memory e) {
            bool dear = bytes4(e) == ReopenOrders.TooDear.selector;
            assertTrue(dear || bytes4(e) == ReopenOrders.TooCheap.selector);
            if (dear) assertGe(amount * 1e20 * 10_000, out * price * (10_000 + bps), "refused only at or past the limit");
            assertEq(usdg.balanceOf(buyer), 10_000 * USD);
        }
        _holdsNothing();
    }
}

contract CallbackPoser {
    address immutable target;

    constructor(address t) { target = t; }

    function pose(int256 owed) external {
        (bool ok, bytes memory ret) = target.call(abi.encodeWithSignature("uniswapV3SwapCallback(int256,int256,bytes)", owed, int256(0), ""));
        if (!ok) assembly { revert(add(ret, 0x20), mload(ret)) }
    }
}
