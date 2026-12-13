// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {MarketClock} from "../src/MarketClock.sol";
import {IMarketClock} from "../src/interfaces/IMarketClock.sol";
import {MarketHoursOracle, IMorphoOracle, IChainlinkFeed} from "../src/adapters/MarketHoursOracle.sol";
import {MockClock} from "./mocks/MockClock.sol";
import {NonceRaw} from "./MarketClockStatus.t.sol";

/// A Morpho oracle that answers a settable price, can be told to revert, and may or may not expose BASE_FEED_1.
contract MockBaseOracle is IMorphoOracle {
    error BaseBroken();

    uint256 public p = 128_641_761_720_000_000_000_000_000; // wNVDAx's live answer on 13 Dec 2026
    bool public broken;
    address public feed;

    constructor(address feed_) {
        feed = feed_;
    }

    function set(uint256 p_) external { p = p_; }
    function setBroken(bool b) external { broken = b; }

    function price() external view returns (uint256) {
        if (broken) revert BaseBroken();
        return p;
    }

    function BASE_FEED_1() external view returns (address) {
        return feed;
    }
}

/// Same, without BASE_FEED_1: the constructor must accept it as given.
contract MockBareOracle is IMorphoOracle {
    function price() external pure returns (uint256) { return 1e36; }
}

/// A Chainlink feed with a settable updatedAt.
contract MockFeed is IChainlinkFeed {
    uint256 public updatedAt;

    function setUpdatedAt(uint256 t) external { updatedAt = t; }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (1, 12_864_176_172, updatedAt, updatedAt, 1);
    }
}

contract MarketHoursOracleTest is Test {
    uint256 constant T0 = 1_797_000_000; // Fri 11 Dec 2026, mid-session
    uint256 constant SHUT = 15 minutes;
    uint256 constant OPEN = 60 minutes;
    uint256 constant MAX = 120 hours;

    MockClock clock;
    MockFeed feed;
    MockBaseOracle base;
    MarketHoursOracle oracle;
    address w = makeAddr("wNVDAx");
    address guardian = makeAddr("guardian");

    function setUp() public {
        vm.warp(T0);
        clock = new MockClock();
        feed = new MockFeed();
        base = new MockBaseOracle(address(feed));
        oracle = _deploy(address(base), address(feed), guardian, SHUT, OPEN, MAX);
        // Default: open, full cap, feed just updated.
        clock.set(w, IMarketClock.Regime.MARKET, 20_000_000);
        feed.setUpdatedAt(block.timestamp);
    }

    function _deploy(address b, address f, address g, uint256 s, uint256 o, uint256 m)
        internal
        returns (MarketHoursOracle)
    {
        return new MarketHoursOracle(
            IMorphoOracle(b), IChainlinkFeed(f), IMarketClock(address(clock)), w, g, s, o, m
        );
    }

    /// Feed last moved `age` seconds ago. Clock attestations stay fresh (MockClock never goes stale by itself).
    function _age(uint256 age) internal {
        feed.setUpdatedAt(block.timestamp - age);
    }

    function _verdict() internal view returns (MarketHoursOracle.Verdict v) {
        (v,,) = oracle.check();
    }

    // --- pricing is BASE's, bit for bit ---------------------------------------------------------------------

    function test_open_and_fresh_returns_base_price_exactly() public {
        assertEq(oracle.price(), base.price());
        base.set(7);
        assertEq(oracle.price(), 7);
        assertEq(uint8(_verdict()), uint8(MarketHoursOracle.Verdict.PRICED));
        assertTrue(oracle.isPricing());
    }

    function test_base_revert_propagates_with_base_error() public {
        base.setBroken(true);
        vm.expectRevert(MockBaseOracle.BaseBroken.selector);
        oracle.price();
    }

    function test_basePrice_ignores_the_guard() public {
        clock.set(w, IMarketClock.Regime.CLOSED, 0);
        _age(2 days);
        assertEq(oracle.basePrice(), base.price());
    }

    // --- rule 1: shut + still feed ------------------------------------------------------------------------

    function test_weekend_shut_and_still_feed_refuses() public {
        clock.set(w, IMarketClock.Regime.CLOSED, 0);
        _age(17 hours);
        vm.expectRevert(abi.encodeWithSelector(MarketHoursOracle.MarketShut.selector, w, 17 hours));
        oracle.price();
        assertEq(uint8(_verdict()), uint8(MarketHoursOracle.Verdict.REFUSED_MARKET_SHUT));
        assertFalse(oracle.isPricing());
    }

    function test_shut_threshold_is_inclusive() public {
        clock.set(w, IMarketClock.Regime.CLOSED, 0);
        _age(SHUT - 1);
        assertEq(oracle.price(), base.price());
        _age(SHUT);
        vm.expectRevert(abi.encodeWithSelector(MarketHoursOracle.MarketShut.selector, w, SHUT));
        oracle.price();
    }

    /// The issuer's 5-minute cut before a session ends, or a one-round attestor blip: the clock says shut but
    /// the feed is still moving, so nothing changes.
    function test_shut_while_feed_still_moving_prices() public {
        clock.set(w, IMarketClock.Regime.CLOSED, 0);
        _age(90);
        assertEq(oracle.price(), base.price());
        assertEq(uint8(_verdict()), uint8(MarketHoursOracle.Verdict.PRICED));
    }

    function test_open_label_with_zero_cap_counts_as_shut() public {
        clock.set(w, IMarketClock.Regime.MARKET, 0);
        _age(1 hours);
        vm.expectRevert(abi.encodeWithSelector(MarketHoursOracle.MarketShut.selector, w, 1 hours));
        oracle.price();
    }

    function test_issuer_halt_counts_as_shut() public {
        clock.setHalted(w, true);
        _age(20 minutes);
        vm.expectRevert(abi.encodeWithSelector(MarketHoursOracle.MarketShut.selector, w, 20 minutes));
        oracle.price();
    }

    // --- rule 2: open + feed behind -----------------------------------------------------------------------

    function test_reopen_before_first_feed_update_refuses() public {
        // Monday 01:00 UTC: the clock is open again, the feed still carries Friday's last answer.
        clock.set(w, IMarketClock.Regime.OVERNIGHT, 5_000_000);
        _age(48 hours);
        vm.expectRevert(abi.encodeWithSelector(MarketHoursOracle.FeedBehindMarket.selector, w, 48 hours));
        oracle.price();
        assertEq(uint8(_verdict()), uint8(MarketHoursOracle.Verdict.REFUSED_FEED_BEHIND_MARKET));
        // The feed's first update ends it.
        feed.setUpdatedAt(block.timestamp);
        assertEq(oracle.price(), base.price());
    }

    function test_open_threshold_is_inclusive_and_quiet_feed_below_it_prices() public {
        _age(OPEN - 1);
        assertEq(oracle.price(), base.price());
        _age(OPEN);
        vm.expectRevert(abi.encodeWithSelector(MarketHoursOracle.FeedBehindMarket.selector, w, OPEN));
        oracle.price();
    }

    function test_rule_two_can_be_disabled() public {
        MarketHoursOracle o = _deploy(address(base), address(feed), guardian, SHUT, 0, MAX);
        _age(48 hours);
        assertEq(o.price(), base.price());
        clock.set(w, IMarketClock.Regime.CLOSED, 0);
        vm.expectRevert(abi.encodeWithSelector(MarketHoursOracle.MarketShut.selector, w, 48 hours));
        o.price();
    }

    // --- rule 3: corporate-action blackout -----------------------------------------------------------------

    function test_blackout_refuses_even_with_a_live_feed() public {
        clock.setBlackout(w, true);
        vm.expectRevert(abi.encodeWithSelector(MarketHoursOracle.CorporateActionBlackout.selector, w));
        oracle.price();
        assertEq(uint8(_verdict()), uint8(MarketHoursOracle.Verdict.REFUSED_BLACKOUT));
        clock.setBlackout(w, false);
        assertEq(oracle.price(), base.price());
    }

    // --- fallbacks: worst case is BASE ---------------------------------------------------------------------

    function test_clock_not_watching_prices_whatever_else_is_true() public {
        clock.set(w, IMarketClock.Regime.UNKNOWN, 0);
        clock.setBlackout(w, true);
        clock.setHalted(w, true);
        _age(3 days);
        assertEq(oracle.price(), base.price());
        assertEq(uint8(_verdict()), uint8(MarketHoursOracle.Verdict.PRICED_CLOCK_NOT_WATCHING));
    }

    function test_refusal_never_outlasts_max_pause() public {
        clock.set(w, IMarketClock.Regime.CLOSED, 0);
        _age(MAX);
        vm.expectRevert(abi.encodeWithSelector(MarketHoursOracle.MarketShut.selector, w, MAX));
        oracle.price();
        _age(MAX + 1);
        assertEq(oracle.price(), base.price());
        assertEq(uint8(_verdict()), uint8(MarketHoursOracle.Verdict.PRICED_PAUSE_EXPIRED));
        // Also past a blackout: the escape is total.
        clock.setBlackout(w, true);
        assertEq(oracle.price(), base.price());
    }

    function test_feed_updatedAt_in_the_future_reads_as_fresh() public {
        clock.set(w, IMarketClock.Regime.CLOSED, 0);
        feed.setUpdatedAt(block.timestamp + 10);
        assertEq(oracle.price(), base.price());
    }

    // --- guardian ------------------------------------------------------------------------------------------

    function test_guardian_switches_off_once_and_for_good() public {
        clock.set(w, IMarketClock.Regime.CLOSED, 0);
        _age(1 days);
        vm.expectRevert();
        oracle.price();

        vm.expectRevert(MarketHoursOracle.NotGuardian.selector);
        oracle.switchOff();

        vm.expectEmit(true, false, false, false, address(oracle));
        emit MarketHoursOracle.GuardSwitchedOff(guardian);
        vm.prank(guardian);
        oracle.switchOff();

        assertTrue(oracle.guardOff());
        assertEq(oracle.price(), base.price());
        assertTrue(oracle.isPricing());
        (MarketHoursOracle.Verdict v, uint256 age, IMarketClock.Regime r) = oracle.check();
        assertEq(uint8(v), uint8(MarketHoursOracle.Verdict.PRICED_GUARD_OFF));
        assertEq(age, 1 days);
        assertEq(uint8(r), uint8(IMarketClock.Regime.CLOSED));

        vm.prank(guardian);
        vm.expectRevert(MarketHoursOracle.GuardAlreadyOff.selector);
        oracle.switchOff();
    }

    function test_zero_guardian_means_nobody_can_switch_off() public {
        MarketHoursOracle o = _deploy(address(base), address(feed), address(0), SHUT, OPEN, MAX);
        vm.prank(address(0));
        vm.expectRevert(MarketHoursOracle.NotGuardian.selector);
        o.switchOff();
    }

    // --- constructor ---------------------------------------------------------------------------------------

    function test_constructor_rejects_zero_addresses() public {
        vm.expectRevert(MarketHoursOracle.ZeroAddress.selector);
        new MarketHoursOracle(IMorphoOracle(address(0)), feed, clock, w, guardian, SHUT, OPEN, MAX);
        vm.expectRevert(MarketHoursOracle.ZeroAddress.selector);
        new MarketHoursOracle(base, IChainlinkFeed(address(0)), clock, w, guardian, SHUT, OPEN, MAX);
        vm.expectRevert(MarketHoursOracle.ZeroAddress.selector);
        new MarketHoursOracle(base, feed, IMarketClock(address(0)), w, guardian, SHUT, OPEN, MAX);
        vm.expectRevert(MarketHoursOracle.ZeroAddress.selector);
        new MarketHoursOracle(base, feed, clock, address(0), guardian, SHUT, OPEN, MAX);
    }

    function test_constructor_rejects_bad_windows() public {
        vm.expectRevert(MarketHoursOracle.BadWindows.selector);
        _deploy(address(base), address(feed), guardian, 0, OPEN, MAX); // rule 1 off is not allowed
        vm.expectRevert(MarketHoursOracle.BadWindows.selector);
        _deploy(address(base), address(feed), guardian, SHUT, OPEN, SHUT); // max pause must exceed rule 1
        vm.expectRevert(MarketHoursOracle.BadWindows.selector);
        _deploy(address(base), address(feed), guardian, SHUT, SHUT - 1, MAX); // open stricter than shut
        vm.expectRevert(MarketHoursOracle.BadWindows.selector);
        _deploy(address(base), address(feed), guardian, SHUT, MAX, MAX); // max pause must exceed rule 2
    }

    function test_constructor_rejects_a_feed_base_does_not_use() public {
        MockFeed other = new MockFeed();
        vm.expectRevert(abi.encodeWithSelector(MarketHoursOracle.FeedMismatch.selector, address(feed), address(other)));
        _deploy(address(base), address(other), guardian, SHUT, OPEN, MAX);
    }

    function test_constructor_accepts_a_base_without_BASE_FEED_1() public {
        MockBareOracle bare = new MockBareOracle();
        MarketHoursOracle o = _deploy(address(bare), address(feed), guardian, SHUT, OPEN, MAX);
        assertEq(o.price(), 1e36);
    }

    // --- price() and check() never disagree ----------------------------------------------------------------

    /// The rule, written out again independently of the implementation.
    function _spec(uint8 regime, uint128 cap, bool blackout, bool halted, uint256 age)
        internal
        pure
        returns (MarketHoursOracle.Verdict)
    {
        if (regime == 0) return MarketHoursOracle.Verdict.PRICED_CLOCK_NOT_WATCHING;
        if (age > MAX) return MarketHoursOracle.Verdict.PRICED_PAUSE_EXPIRED;
        if (blackout) return MarketHoursOracle.Verdict.REFUSED_BLACKOUT;
        bool shut = regime == 1 || cap == 0 || halted;
        if (shut) return age >= SHUT ? MarketHoursOracle.Verdict.REFUSED_MARKET_SHUT : MarketHoursOracle.Verdict.PRICED;
        if (age >= OPEN) return MarketHoursOracle.Verdict.REFUSED_FEED_BEHIND_MARKET;
        return MarketHoursOracle.Verdict.PRICED;
    }

    function testFuzz_price_reverts_exactly_when_check_refuses(
        uint8 regime,
        uint128 cap,
        bool blackout,
        bool halted,
        uint256 age
    ) public {
        regime = uint8(bound(regime, 0, 4));
        cap = uint128(bound(cap, 0, 2));
        age = bound(age, 0, 7 days);
        clock.set(w, IMarketClock.Regime(regime), cap);
        clock.setBlackout(w, blackout);
        clock.setHalted(w, halted);
        _age(age);

        MarketHoursOracle.Verdict v = _verdict();
        assertEq(uint8(v), uint8(_spec(regime, cap, blackout, halted, age)), "check() vs spec");
        assertEq(oracle.isPricing(), v < MarketHoursOracle.Verdict.REFUSED_MARKET_SHUT, "isPricing vs check");

        (bool ok, bytes memory ret) = address(oracle).staticcall(abi.encodeCall(MarketHoursOracle.price, ()));
        if (v < MarketHoursOracle.Verdict.REFUSED_MARKET_SHUT) {
            assertTrue(ok, "priced verdict must price");
            assertEq(abi.decode(ret, (uint256)), base.price(), "priced answer is BASE's");
        } else {
            assertFalse(ok, "refused verdict must revert");
        }
    }
}

/// Against the MarketClock that ships, so "not watching" is shown on the real 30-minute staleness rule.
contract MarketHoursOracleRealClockTest is Test {
    uint256 constant T0 = 1_797_000_000;
    MarketClock clock;
    NonceRaw raw;
    MockFeed feed;
    MockBaseOracle base;
    MarketHoursOracle oracle;
    address w = makeAddr("wNVDAx");
    address attestor = makeAddr("attestor");

    function setUp() public {
        vm.warp(T0);
        raw = new NonceRaw();
        address[] memory a = new address[](1);
        a[0] = attestor;
        clock = new MarketClock(address(this), a);
        clock.registerAsset(w, address(raw), bytes4("XNAS"), 1);
        feed = new MockFeed();
        base = new MockBaseOracle(address(feed));
        oracle = new MarketHoursOracle(base, feed, clock, w, address(0), 15 minutes, 60 minutes, 120 hours);
    }

    function _attest(IMarketClock.Regime r, uint128 cap) internal {
        vm.prank(attestor);
        clock.attest(w, r, cap, uint64(block.timestamp + 1 hours), false, bytes32(0));
    }

    function test_never_attested_prices() public {
        feed.setUpdatedAt(block.timestamp - 2 days);
        assertEq(oracle.price(), base.price());
    }

    function test_shut_refuses_until_the_attestor_goes_quiet_then_prices() public {
        feed.setUpdatedAt(block.timestamp);
        _attest(IMarketClock.Regime.CLOSED, 0);
        vm.warp(block.timestamp + 20 minutes);
        vm.expectRevert(abi.encodeWithSelector(MarketHoursOracle.MarketShut.selector, w, 20 minutes));
        oracle.price();
        // Attestor stops writing (out of gas, down). After MarketClock's 30-minute age limit it is not watching.
        vm.warp(block.timestamp + 11 minutes);
        assertEq(oracle.price(), base.price());
    }

    function test_nonce_change_opens_a_blackout_that_refuses() public {
        feed.setUpdatedAt(block.timestamp);
        _attest(IMarketClock.Regime.MARKET, 20_000_000);
        raw.bump();
        _attest(IMarketClock.Regime.MARKET, 20_000_000);
        vm.expectRevert(abi.encodeWithSelector(MarketHoursOracle.CorporateActionBlackout.selector, w));
        oracle.price();
        vm.warp(block.timestamp + 15 minutes);
        feed.setUpdatedAt(block.timestamp);
        _attest(IMarketClock.Regime.MARKET, 20_000_000);
        assertEq(oracle.price(), base.price());
    }
}
