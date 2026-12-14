// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test, console2} from "forge-std/Test.sol";
import {IMarketClock} from "../../src/interfaces/IMarketClock.sol";
import {MarketHoursOracle, IMorphoOracle, IChainlinkFeed} from "../../src/adapters/MarketHoursOracle.sol";

struct MarketParams {
    address loanToken;
    address collateralToken;
    address oracle;
    address irm;
    uint256 lltv;
}

/// The Morpho Blue functions this test touches.
interface IMorpho {
    function createMarket(MarketParams memory marketParams) external;
    function supply(MarketParams memory mp, uint256 assets, uint256 shares, address onBehalf, bytes memory data)
        external
        returns (uint256, uint256);
    function withdraw(MarketParams memory mp, uint256 assets, uint256 shares, address onBehalf, address receiver)
        external
        returns (uint256, uint256);
    function supplyCollateral(MarketParams memory mp, uint256 assets, address onBehalf, bytes memory data) external;
    function withdrawCollateral(MarketParams memory mp, uint256 assets, address onBehalf, address receiver) external;
    function borrow(MarketParams memory mp, uint256 assets, uint256 shares, address onBehalf, address receiver)
        external
        returns (uint256, uint256);
    function repay(MarketParams memory mp, uint256 assets, uint256 shares, address onBehalf, bytes memory data)
        external
        returns (uint256, uint256);
    function liquidate(MarketParams memory mp, address borrower, uint256 seizedAssets, uint256 repaidShares, bytes memory data)
        external
        returns (uint256, uint256);
    function isIrmEnabled(address irm) external view returns (bool);
    function isLltvEnabled(uint256 lltv) external view returns (bool);
}

interface IERC20Min {
    function approve(address, uint256) external returns (bool);
    function balanceOf(address) external view returns (uint256);
}

/// MarketHoursOracle wrapped around the oracle of Morpho's live wNVDAx/USDC market on X Layer, in a fresh Morpho
/// market on a fork: the same tokens, the same Chainlink feed, the same MarketClock, the same IRM and LLTV.
/// MarketClock and the feed are driven with vm.mockCall so each scenario is deterministic whatever the fork time;
/// the feed's real answer is kept, so BASE prices exactly as it does live.
contract MarketHoursOracleForkTest is Test {
    IMorpho constant MORPHO = IMorpho(0xeb00C490E888286357dC5B0a35D37D9260D11Ab5);
    address constant USDC = 0xB6CEceAB302E2E4948951eE7843FC24E92933061;
    address constant W_NVDA = 0xa8ddb5Cd96b5222AFe198316E9A57CAA642850D5;
    address constant LIVE_ORACLE = 0x787f5aCC336AFB68f72F125a5E20B0f0849E27dd; // live market 0x0c19a193…5601
    address constant FEED = 0x761FE3B4C1043862bB0c53F5fAAe19F159F6b303; // "wNVDAx-USD (Calculated)"
    address constant CLOCK = 0x160Dc415902971a7a9B5ade7f43005b36FE5B09b;
    address constant IRM = 0x5688FF1aBC4089cB69dC0F56727E696A49D77E24;
    uint256 constant LLTV = 0.77e18; // the live market's

    MarketHoursOracle oracle;
    MarketParams mp;
    address lender = makeAddr("lender");
    address borrower = makeAddr("borrower");
    address liquidator = makeAddr("liquidator");
    address guardian = makeAddr("guardian");

    int256 liveAnswer;
    uint80 liveRound;

    function setUp() public {
        vm.createSelectFork("xlayer");
        oracle = new MarketHoursOracle(
            IMorphoOracle(LIVE_ORACLE),
            IChainlinkFeed(FEED),
            IMarketClock(CLOCK),
            W_NVDA,
            guardian,
            15 minutes,
            60 minutes,
            4 hours,
            120 hours
        );
        (liveRound, liveAnswer,,,) = IChainlinkFeed(FEED).latestRoundData();

        assertTrue(MORPHO.isIrmEnabled(IRM), "IRM enabled");
        assertTrue(MORPHO.isLltvEnabled(LLTV), "LLTV enabled");
        mp = MarketParams(USDC, W_NVDA, address(oracle), IRM, LLTV);
        MORPHO.createMarket(mp);

        deal(USDC, lender, 100_000e6);
        deal(USDC, liquidator, 100_000e6);
        deal(W_NVDA, borrower, 100e18);
        vm.prank(lender);
        IERC20Min(USDC).approve(address(MORPHO), type(uint256).max);
        vm.prank(liquidator);
        IERC20Min(USDC).approve(address(MORPHO), type(uint256).max);
        vm.startPrank(borrower);
        IERC20Min(W_NVDA).approve(address(MORPHO), type(uint256).max);
        IERC20Min(USDC).approve(address(MORPHO), type(uint256).max);
        vm.stopPrank();
    }

    // --- driving the two sources ---------------------------------------------------------------------------

    function _clock(IMarketClock.Regime r, uint128 cap, bool blackout) internal {
        vm.mockCall(CLOCK, abi.encodeCall(IMarketClock.regime, (W_NVDA)), abi.encode(r));
        vm.mockCall(CLOCK, abi.encodeCall(IMarketClock.primaryCapNow, (W_NVDA)), abi.encode(cap));
        vm.mockCall(CLOCK, abi.encodeCall(IMarketClock.isInMultiplierBlackout, (W_NVDA)), abi.encode(blackout));
        IMarketClock.State memory s = IMarketClock.State(r, cap, 0, uint64(block.timestamp), 0, false);
        vm.mockCall(CLOCK, abi.encodeCall(IMarketClock.stateOf, (W_NVDA)), abi.encode(s));
    }

    /// The feed's live answer, last updated `age` seconds ago.
    function _feed(int256 answer, uint256 age) internal {
        uint256 t = block.timestamp - age;
        vm.mockCall(
            FEED,
            abi.encodeWithSelector(IChainlinkFeed.latestRoundData.selector),
            abi.encode(liveRound, answer, t, t, liveRound)
        );
    }

    function _open() internal {
        _clock(IMarketClock.Regime.MARKET, 20_000_000, false);
        _feed(liveAnswer, 30);
    }

    function _weekend() internal {
        _clock(IMarketClock.Regime.CLOSED, 0, false);
        _feed(liveAnswer, 17 hours);
    }

    function _openPosition() internal {
        _open();
        vm.prank(lender);
        MORPHO.supply(mp, 50_000e6, 0, lender, "");
        vm.startPrank(borrower);
        MORPHO.supplyCollateral(mp, 10e18, borrower, "");
        MORPHO.borrow(mp, 500e6, 0, borrower, borrower);
        vm.stopPrank();
    }

    // --- the live state at the fork block --------------------------------------------------------------------

    function test_live_verdict_and_price_at_fork_block() public view {
        (MarketHoursOracle.Verdict v, uint256 age, IMarketClock.Regime r) = oracle.check();
        console2.log("fork block / time:", block.number, block.timestamp);
        console2.log("clock regime / feed age (s) / verdict:", uint8(r), age, uint8(v));
        console2.log("live oracle price():", IMorphoOracle(LIVE_ORACLE).price());
        assertEq(oracle.basePrice(), IMorphoOracle(LIVE_ORACLE).price(), "basePrice is the live oracle's");
        (bool ok, bytes memory ret) = address(oracle).staticcall(abi.encodeCall(MarketHoursOracle.price, ()));
        bool refused = v == MarketHoursOracle.Verdict.REFUSED_MARKET_SHUT
            || v == MarketHoursOracle.Verdict.REFUSED_FEED_BEHIND_MARKET || v == MarketHoursOracle.Verdict.REFUSED_BLACKOUT;
        assertEq(ok, !refused, "price() agrees with check()");
        if (ok) assertEq(abi.decode(ret, (uint256)), IMorphoOracle(LIVE_ORACLE).price(), "same answer");
    }

    // --- a market's week ---------------------------------------------------------------------------------------

    function test_open_market_works_like_the_live_one() public {
        _openPosition();
        assertEq(oracle.price(), IMorphoOracle(LIVE_ORACLE).price(), "bit-for-bit the live oracle");
        assertEq(IERC20Min(USDC).balanceOf(borrower), 500e6);
        vm.prank(borrower);
        MORPHO.withdrawCollateral(mp, 1e18, borrower, borrower);
    }

    function test_weekend_blocks_only_borrow_and_withdrawCollateral() public {
        _openPosition();
        _weekend();

        vm.startPrank(borrower);
        vm.expectRevert(abi.encodeWithSelector(MarketHoursOracle.MarketShut.selector, W_NVDA, 17 hours));
        MORPHO.borrow(mp, 1e6, 0, borrower, borrower);
        vm.expectRevert(abi.encodeWithSelector(MarketHoursOracle.MarketShut.selector, W_NVDA, 17 hours));
        MORPHO.withdrawCollateral(mp, 1e18, borrower, borrower);

        // Everything that does not read the oracle carries on.
        MORPHO.repay(mp, 100e6, 0, borrower, "");
        MORPHO.supplyCollateral(mp, 1e18, borrower, "");
        vm.stopPrank();
        vm.prank(lender);
        MORPHO.withdraw(mp, 10_000e6, 0, lender, lender);
    }

    function test_reopen_blocks_until_the_feed_first_moves() public {
        _openPosition();
        // Monday 01:00 UTC: MarketClock open, the feed still on Friday's answer.
        _clock(IMarketClock.Regime.OVERNIGHT, 5_000_000, false);
        _feed(liveAnswer, 48 hours);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(MarketHoursOracle.FeedBehindMarket.selector, W_NVDA, 48 hours));
        MORPHO.borrow(mp, 1e6, 0, borrower, borrower);
        // First post-weekend update, 2% lower.
        _feed(liveAnswer * 98 / 100, 5);
        vm.prank(borrower);
        MORPHO.borrow(mp, 1e6, 0, borrower, borrower);
    }

    /// The wSPYx and wAAPLx feeds go quiet for one to three hours on some nights while their venue is open. That
    /// is not a reason to refuse: outside the regular session rule 2 waits four hours, not one.
    function test_quiet_overnight_feed_still_borrows_but_a_quiet_regular_session_does_not() public {
        _openPosition();
        _clock(IMarketClock.Regime.OVERNIGHT, 5_000_000, false);
        _feed(liveAnswer, 3 hours);
        vm.prank(borrower);
        MORPHO.borrow(mp, 1e6, 0, borrower, borrower);

        _clock(IMarketClock.Regime.MARKET, 20_000_000, false);
        _feed(liveAnswer, 61 minutes);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(MarketHoursOracle.FeedBehindMarket.selector, W_NVDA, 61 minutes));
        MORPHO.borrow(mp, 1e6, 0, borrower, borrower);
    }

    /// If the feed ever answered the live oracle but not this contract, the market must keep working as it
    /// does today instead of freezing. Shown on a weekend, when a readable feed would mean a refusal.
    function test_feed_that_denies_this_contract_does_not_freeze_the_market() public {
        _openPosition();
        _clock(IMarketClock.Regime.CLOSED, 0, false);
        vm.clearMockedCalls();
        _clock(IMarketClock.Regime.CLOSED, 0, false);
        SelectiveFeed selective = new SelectiveFeed(LIVE_ORACLE, liveRound, liveAnswer, block.timestamp - 17 hours);
        vm.etch(FEED, address(selective).code);

        (MarketHoursOracle.Verdict v,,) = oracle.check();
        assertEq(uint8(v), uint8(MarketHoursOracle.Verdict.PRICED_FEED_UNREADABLE));
        assertEq(oracle.price(), IMorphoOracle(LIVE_ORACLE).price(), "still the live oracle's answer");
        vm.prank(borrower);
        MORPHO.borrow(mp, 1e6, 0, borrower, borrower);
        vm.prank(liquidator);
        vm.expectRevert(bytes("position is healthy")); // liquidate reached its health check: the oracle answered
        MORPHO.liquidate(mp, borrower, 1e18, 0, "");
    }

    function test_issuer_cut_with_live_feed_changes_nothing() public {
        _openPosition();
        _clock(IMarketClock.Regime.CLOSED, 0, false);
        _feed(liveAnswer, 60);
        vm.prank(borrower);
        MORPHO.borrow(mp, 1e6, 0, borrower, borrower);
    }

    function test_clock_not_watching_or_guard_off_is_the_live_oracle() public {
        _openPosition();
        _weekend();
        _clock(IMarketClock.Regime.UNKNOWN, 0, false); // attestor stopped writing 30+ minutes ago
        vm.prank(borrower);
        MORPHO.borrow(mp, 1e6, 0, borrower, borrower);

        _weekend();
        vm.prank(guardian);
        oracle.switchOff();
        vm.prank(borrower);
        MORPHO.borrow(mp, 1e6, 0, borrower, borrower);
    }

    /// The trade-off, shown rather than hidden: liquidations wait for the reopen too.
    function test_liquidation_waits_for_the_reopen() public {
        _openPosition(); // 500 USDC against 10 wNVDAx

        // Price falls 95% while open: liquidatable.
        _clock(IMarketClock.Regime.MARKET, 20_000_000, false);
        _feed(liveAnswer / 20, 30);
        uint256 snap = vm.snapshotState();
        vm.prank(liquidator);
        MORPHO.liquidate(mp, borrower, 1e18, 0, "");
        vm.revertToState(snap);

        // Same position, but the market is shut and the feed still.
        _clock(IMarketClock.Regime.CLOSED, 0, false);
        _feed(liveAnswer / 20, 17 hours);
        vm.prank(liquidator);
        vm.expectRevert(abi.encodeWithSelector(MarketHoursOracle.MarketShut.selector, W_NVDA, 17 hours));
        MORPHO.liquidate(mp, borrower, 1e18, 0, "");
    }

    function test_gas_overhead_of_the_guard() public {
        _open();
        uint256 g0 = gasleft();
        IMorphoOracle(LIVE_ORACLE).price();
        uint256 baseGas = g0 - gasleft();
        g0 = gasleft();
        oracle.price();
        uint256 guardedGas = g0 - gasleft();
        console2.log("live oracle price() gas:", baseGas);
        console2.log("guarded price() gas:", guardedGas);
        assertLt(guardedGas, baseGas + 60_000, "overhead stays small");
    }
}

/// Stands in for the Chainlink feed when it answers one reader only, as a proxy with an access list would.
contract SelectiveFeed {
    address immutable ALLOWED;
    uint80 immutable ROUND;
    int256 immutable ANSWER;
    uint256 immutable UPDATED_AT;

    constructor(address allowed, uint80 round, int256 answer, uint256 updatedAt) {
        ALLOWED = allowed;
        ROUND = round;
        ANSWER = answer;
        UPDATED_AT = updatedAt;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        require(msg.sender == ALLOWED, "No access");
        return (ROUND, ANSWER, UPDATED_AT, UPDATED_AT, ROUND);
    }
}
