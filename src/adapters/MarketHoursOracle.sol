// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IMarketClock} from "../interfaces/IMarketClock.sol";

/// @dev Morpho Blue's oracle interface: the price of 1 unit of collateral in loan-token units, scaled by
///      1e36 and adjusted for both tokens' decimals.
interface IMorphoOracle {
    function price() external view returns (uint256);
}

/// @dev The one Chainlink read this contract makes: when the feed last moved.
interface IChainlinkFeed {
    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}

/// @dev MorphoChainlinkOracleV2 exposes its first base feed. Used only to check, at construction, that FEED is
///      the feed BASE actually prices from.
interface IHasBaseFeedOne {
    function BASE_FEED_1() external view returns (address);
}

/// @title MarketHoursOracle
/// @notice A Morpho Blue oracle for a wrapped xStock. It returns exactly what the market's existing oracle
///         returns, and refuses to answer (reverts) only while that answer is a price nobody can trade against:
///         the issuer has stopped creating and redeeming the token, AND the Chainlink feed has stopped moving.
///
/// @dev WHY. Every xStock market on Morpho X Layer prices its collateral from one Chainlink "(Calculated)" feed.
///      The feed follows the stock, so it stops when the stock's venue shuts: about 48 hours every weekend and
///      longer over holidays. The token does not stop: it keeps trading on X Layer, with nothing holding it to
///      the frozen number. For those hours a borrower can open debt, or pull collateral, against a price that
///      everyone knows is out of date, and the lender learns the real price only at the reopen.
///
///      WHAT CHANGES IN THE MARKET. Morpho Blue reads `price()` in exactly three places: `borrow`,
///      `withdrawCollateral` and `liquidate` (and so anything built on them, such as pre-liquidation). While this
///      oracle refuses, those three revert. Nothing else in Morpho reads the oracle, so `supply`, `withdraw`,
///      `repay`, `supplyCollateral`, interest accrual and every vault, adapter and allocator flow carry on as usual.
///      Lenders can always exit; borrowers can always repay and add collateral.
///
///      THE RULE. `price()` reverts only when MarketClock is watching (its attestation for WRAPPER is fresh) and:
///        1. MarketClock says the primary market is shut (CLOSED, a zero primary cap, or an issuer halt) and the
///           feed has not updated for STALE_WHEN_SHUT seconds  -> MarketShut;
///        2. MarketClock says the market is open but the feed has not updated for STALE_WHEN_OPEN seconds in
///           the regular session, or STALE_OFF_HOURS seconds in the extended and overnight sessions. This is the
///           gap after a reopen before the feed's first post-closure update, and a feed that has stopped while
///           the stock trades  -> FeedBehindMarket; or
///        3. MarketClock is inside a corporate-action blackout (the 15 minutes after the token's share
///           multiplier changes, which xStocks asks integrators to pause around)  -> CorporateActionBlackout.
///      Two independent sources have to agree before rules 1 and 2 bite, so a brief MarketClock "shut" while
///      the feed is still moving (the issuer's 5-minute cut before each session end, or a one-round attestor
///      blip) changes nothing.
///
///      WORST CASE IS TODAY'S ORACLE. In every failure this contract falls back to returning BASE's answer
///      unchanged, never to refusing:
///        - MarketClock not watching: never attested, or its last attestation is older than 30 minutes (its
///          attestor is down or out of gas). Note this is the opposite of MarketClock's own fail-closed
///          default, on purpose: a lending market must not lose liquidations because Curb stopped writing.
///        - The feed has not moved for more than MAX_PAUSE: a refusal can never outlast this, whatever the
///          clock says, so a wrong or compromised attestor cannot freeze a market indefinitely.
///        - This contract cannot read the feed's age (the feed reverts for it, or returns nothing usable).
///          BASE reads the same feed for its price, so this only matters if the feed answers BASE and not
///          this contract; a market must not freeze over that.
///        - GUARDIAN has switched the guard off. That switch is one-way and can only restore BASE's behaviour.
///      Pricing itself is untouched: when this contract answers, the answer is BASE.price(), bit for bit, and
///      if BASE reverts this reverts with BASE's error. So `price()` can revert in exactly three ways: BASE's
///      own revert, one of the three refusals above, or NotEnoughGas (see `_feedAge`). MarketClock is immutable
///      and the four views read here only load storage, so they cannot revert.
///
///      For apps that display a price during a closure, `basePrice()` returns BASE's answer without the guard,
///      and `check()` reports what `price()` would do now and why, without reverting.
contract MarketHoursOracle is IMorphoOracle {
    /// @notice What `price()` does right now, and why.
    enum Verdict {
        PRICED, // MarketClock is watching and nothing is stale
        PRICED_CLOCK_NOT_WATCHING, // MarketClock's attestation is stale or missing: BASE's answer, unguarded
        PRICED_PAUSE_EXPIRED, // the feed has been still for more than MAX_PAUSE: BASE's answer, unguarded
        PRICED_GUARD_OFF, // GUARDIAN switched the guard off: BASE's answer, unguarded
        REFUSED_MARKET_SHUT, // rule 1
        REFUSED_FEED_BEHIND_MARKET, // rule 2
        REFUSED_BLACKOUT, // rule 3
        PRICED_FEED_UNREADABLE // this contract could not read the feed's age: BASE's answer, unguarded
    }

    error MarketShut(address wrapper, uint256 feedAge);
    error FeedBehindMarket(address wrapper, uint256 feedAge);
    error CorporateActionBlackout(address wrapper);
    error ZeroAddress();
    error BadWindows();
    error FeedMismatch(address baseFeed, address feed);
    error NotGuardian();
    error GuardAlreadyOff();
    /// @dev The feed read failed and the caller had not left enough gas to prove the failure was the feed's.
    error NotEnoughGas();

    event GuardSwitchedOff(address indexed guardian);

    /// @notice The market's existing oracle. Every answer this contract gives is BASE.price().
    IMorphoOracle public immutable BASE;
    /// @notice The Chainlink feed BASE prices from. Read only for its `updatedAt`.
    IChainlinkFeed public immutable FEED;
    /// @notice Curb's MarketClock (0x160Dc415902971a7a9B5ade7f43005b36FE5B09b on X Layer).
    IMarketClock public immutable CLOCK;
    /// @notice The collateral token, as MarketClock knows it.
    address public immutable WRAPPER;
    /// @notice May switch the guard off, once, for good. address(0) makes the contract fully immutable.
    address public immutable GUARDIAN;
    /// @notice Rule 1: seconds the feed must have been still while MarketClock says shut.
    uint256 public immutable STALE_WHEN_SHUT;
    /// @notice Rule 2, regular session (regime MARKET): seconds the feed must have been still while MarketClock
    ///         says open. 0 disables rule 2 in the regular session.
    uint256 public immutable STALE_WHEN_OPEN;
    /// @notice Rule 2, extended and overnight sessions, where feeds update far less often. 0 disables rule 2 there.
    uint256 public immutable STALE_OFF_HOURS;
    /// @notice No refusal once the feed has been still for longer than this.
    uint256 public immutable MAX_PAUSE;

    /// @dev Gas handed to the feed read. A read costs a few thousand gas; this is a ceiling, not an estimate.
    uint256 internal constant FEED_READ_GAS = 100_000;
    /// @dev With at least this much gas left before the read, EIP-150 forwards the whole of FEED_READ_GAS.
    uint256 internal constant FEED_READ_FLOOR = 110_000;

    /// @notice True once GUARDIAN has switched the guard off. Never goes back.
    bool public guardOff;

    constructor(
        IMorphoOracle base,
        IChainlinkFeed feed,
        IMarketClock clock,
        address wrapper,
        address guardian,
        uint256 staleWhenShut,
        uint256 staleWhenOpen,
        uint256 staleOffHours,
        uint256 maxPause
    ) {
        if (address(base) == address(0) || address(feed) == address(0) || address(clock) == address(0)) {
            revert ZeroAddress();
        }
        if (wrapper == address(0)) revert ZeroAddress();
        if (staleWhenShut == 0 || maxPause <= staleWhenShut) revert BadWindows();
        if (staleWhenOpen != 0 && (staleWhenOpen < staleWhenShut || maxPause <= staleWhenOpen)) revert BadWindows();
        if (staleOffHours != 0 && (staleOffHours < staleWhenShut || maxPause <= staleOffHours)) revert BadWindows();

        // If BASE says which feed it prices from, FEED must be that feed: watching any other feed's clock would
        // make the staleness test meaningless. An oracle without BASE_FEED_1 is accepted as given.
        try IHasBaseFeedOne(address(base)).BASE_FEED_1() returns (address baseFeed) {
            if (baseFeed != address(feed)) revert FeedMismatch(baseFeed, address(feed));
        } catch {}

        BASE = base;
        FEED = feed;
        CLOCK = clock;
        WRAPPER = wrapper;
        GUARDIAN = guardian;
        STALE_WHEN_SHUT = staleWhenShut;
        STALE_WHEN_OPEN = staleWhenOpen;
        STALE_OFF_HOURS = staleOffHours;
        MAX_PAUSE = maxPause;
    }

    /// @notice BASE.price(), unless the price is stale by the rule in the contract notes, in which case it
    ///         reverts with MarketShut, FeedBehindMarket or CorporateActionBlackout.
    function price() external view returns (uint256 p) {
        p = BASE.price();
        if (guardOff) return p;
        (Verdict v, uint256 age,) = _check();
        if (v == Verdict.REFUSED_MARKET_SHUT) revert MarketShut(WRAPPER, age);
        if (v == Verdict.REFUSED_FEED_BEHIND_MARKET) revert FeedBehindMarket(WRAPPER, age);
        if (v == Verdict.REFUSED_BLACKOUT) revert CorporateActionBlackout(WRAPPER);
    }

    /// @notice BASE's answer without the guard. For display only; a market reads `price()`.
    function basePrice() external view returns (uint256) {
        return BASE.price();
    }

    /// @notice What `price()` would do now and why, without reverting.
    /// @return verdict See Verdict. `price()` reverts exactly when this starts with REFUSED_.
    /// @return feedAge Seconds since the feed last updated (0 when MarketClock is not watching, or when the
    ///         feed could not be read).
    /// @return regime MarketClock's regime for WRAPPER (UNKNOWN when it is not watching).
    function check() external view returns (Verdict verdict, uint256 feedAge, IMarketClock.Regime regime) {
        if (guardOff) {
            (, feedAge) = _feedAge();
            return (Verdict.PRICED_GUARD_OFF, feedAge, CLOCK.regime(WRAPPER));
        }
        return _check();
    }

    /// @notice True when `price()` would answer now.
    function isPricing() external view returns (bool) {
        if (guardOff) return true;
        (Verdict v,,) = _check();
        return v != Verdict.REFUSED_MARKET_SHUT && v != Verdict.REFUSED_FEED_BEHIND_MARKET
            && v != Verdict.REFUSED_BLACKOUT;
    }

    /// @notice Switch the guard off for good, making this contract return BASE's answer at all times.
    function switchOff() external {
        if (GUARDIAN == address(0) || msg.sender != GUARDIAN) revert NotGuardian();
        if (guardOff) revert GuardAlreadyOff();
        guardOff = true;
        emit GuardSwitchedOff(msg.sender);
    }

    /// @dev Reads MarketClock first, so a clock that is not watching costs one call and no feed read.
    ///      `primaryCapNow` and `regime` fail closed on a stale attestation, but regime() has already proved
    ///      this one fresh; `stateOf` is read only for `halted`, which can only make the answer "shut".
    function _check() internal view returns (Verdict, uint256 age, IMarketClock.Regime r) {
        r = CLOCK.regime(WRAPPER);
        if (r == IMarketClock.Regime.UNKNOWN) return (Verdict.PRICED_CLOCK_NOT_WATCHING, 0, r);

        bool readable;
        (readable, age) = _feedAge();
        if (!readable) return (Verdict.PRICED_FEED_UNREADABLE, 0, r);
        if (age > MAX_PAUSE) return (Verdict.PRICED_PAUSE_EXPIRED, age, r);
        if (CLOCK.isInMultiplierBlackout(WRAPPER)) return (Verdict.REFUSED_BLACKOUT, age, r);

        bool shut = r == IMarketClock.Regime.CLOSED || CLOCK.primaryCapNow(WRAPPER) == 0
            || CLOCK.stateOf(WRAPPER).halted;
        if (shut) {
            return (age >= STALE_WHEN_SHUT ? Verdict.REFUSED_MARKET_SHUT : Verdict.PRICED, age, r);
        }
        uint256 limit = r == IMarketClock.Regime.MARKET ? STALE_WHEN_OPEN : STALE_OFF_HOURS;
        if (limit != 0 && age >= limit) return (Verdict.REFUSED_FEED_BEHIND_MARKET, age, r);
        return (Verdict.PRICED, age, r);
    }

    /// @dev Seconds since the feed last updated, and whether it could be read at all. A feed that reverts, or
    ///      returns fewer than the five words of `latestRoundData`, is "unreadable" and the caller prices
    ///      unguarded, so a broken read can never freeze a market.
    ///
    ///      That fallback must not be something a caller can force. A read that runs out of gas looks the same
    ///      as a read that reverts, and whoever sends a transaction chooses its gas. So the read gets a fixed
    ///      FEED_READ_GAS, and a failure only counts when at least FEED_READ_FLOOR gas was left before it: then
    ///      EIP-150 forwarded the whole allowance and the result is the same for every caller. A failure with
    ///      less gas than that reverts with NotEnoughGas. A successful read needs no headroom.
    function _feedAge() internal view returns (bool readable, uint256 age) {
        uint256 gasBefore = gasleft();
        (bool ok, bytes memory ret) =
            address(FEED).staticcall{gas: FEED_READ_GAS}(abi.encodeCall(IChainlinkFeed.latestRoundData, ()));
        if (ok && ret.length >= 160) {
            uint256 updatedAt;
            assembly ("memory-safe") {
                updatedAt := mload(add(ret, 0x80)) // fourth word of the return data
            }
            return (true, updatedAt >= block.timestamp ? 0 : block.timestamp - updatedAt);
        }
        if (gasBefore < FEED_READ_FLOOR) revert NotEnoughGas();
        return (false, 0);
    }
}
