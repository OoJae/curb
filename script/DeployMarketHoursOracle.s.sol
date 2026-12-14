// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {MarketHoursOracle, IMorphoOracle, IChainlinkFeed} from "../src/adapters/MarketHoursOracle.sol";
import {IMarketClock} from "../src/interfaces/IMarketClock.sol";

interface IMorphoParams {
    function idToMarketParams(bytes32 id)
        external
        view
        returns (address loanToken, address collateralToken, address oracle, address irm, uint256 lltv);
}

interface IClockAssets {
    function assets(address wrapper) external view returns (address raw, bytes4 mic, uint8 hoursMode, bool registered);
}

interface IBaseFeedOne {
    function BASE_FEED_1() external view returns (address);
}

/// One MarketHoursOracle for each of the eight xStock/USDC markets Morpho runs on X Layer, each wrapped around that
/// market's own live oracle. Reference deployments: nothing points at them until a curator creates a market with
/// one, so deploying changes no live market. They exist so anyone can read `check()` on chain and see, live, when
/// each market's price is stale and why.
///
/// Guardian: MarketClock's admin by default (GUARDIAN env to override, `0x0` for none). The guardian can only switch
/// a guard off, which makes that oracle return its market's live answer unchanged; it can never make one refuse.
///
/// Windows: 15 minutes while shut, 60 minutes in the regular session, 4 hours in the extended and overnight
/// sessions, 120 hours at most. The replay in docs/MARKETHOURS_ORACLE.md is where those come from. Override any of
/// them, in seconds, with STALE_WHEN_SHUT, STALE_WHEN_OPEN, STALE_OFF_HOURS and MAX_PAUSE.
///
///   Dry run (no account, nothing signed):
///     forge script script/DeployMarketHoursOracle.s.sol --rpc-url xlayer --sender 0x78a5955b433988198bccA2E8bdC671444798f809
///   Deploy (the lead only):
///     ... --account curb-deployer --password-file ~/.foundry/curb-secrets/curb-deployer.password \
///       --broadcast --verify --verifier sourcify
///
/// No Builder Code, for the reason in DeployStatus.s.sol: a deployment's data is initcode, not calldata.
contract DeployMarketHoursOracle is Script {
    address constant DEPLOYER = 0x78a5955b433988198bccA2E8bdC671444798f809;
    address constant MORPHO = 0xeb00C490E888286357dC5B0a35D37D9260D11Ab5;
    address constant CLOCK = 0x160Dc415902971a7a9B5ade7f43005b36FE5B09b;
    address constant USDC = 0xB6CEceAB302E2E4948951eE7843FC24E92933061;

    struct Windows {
        uint256 shut;
        uint256 open;
        uint256 offHours;
        uint256 maxPause;
    }

    struct M {
        string name;
        bytes32 id;
        address wrapper;
        address oracle;
        address feed;
    }

    function _markets() internal pure returns (M[8] memory m) {
        m[0] = M("wSPYx", 0xdfd1a7454eb7ae5dbbd4399f35e0207255ab479b3ceaf42cd6ec5cf2cbb8ddcc,
            0xE7E553Cd128F0011777323A0b44a7b96EA1CB540, 0xB03Fa908cd4BaD0fa962929cdc53716Eff94b810,
            0xFf1Ad069D1500970e5f0e5375b011C24EA819950);
        m[1] = M("wQQQx", 0x0c852bb690ec939c27ca6771de584d47e97b47a4a988526a739821fc529da9c2,
            0x4C1AE29c159838fC1b224636E28E086EB69101f7, 0x110e7de022cb034d017806AA97d9B69B2023A61c,
            0x70149e006a03dF3739B8C37E4d80145Dea4c09F6);
        m[2] = M("wNVDAx", 0x0c19a193032b01e2ecee6a0a35e9be9a905a78c52f24a56c6a2f64bd2e0b5601,
            0xa8ddb5Cd96b5222AFe198316E9A57CAA642850D5, 0x787f5aCC336AFB68f72F125a5E20B0f0849E27dd,
            0x761FE3B4C1043862bB0c53F5fAAe19F159F6b303);
        m[3] = M("wCRCLx", 0x22cc0f265a4a093b5c128dce91f5e339f4492740fde9ba8883998a6307b729ac,
            0xb11134F14d5B94DB60d4599DfdC3bF1bbA2150e8, 0xd458331982c8B9396375da9181b2CA11461B1450,
            0xbC0E9C5C5F51f93948e6A13d2bAD887BedD5d6Fa);
        m[4] = M("wGOOGLx", 0xeb1d5993406983798777f691ad975422e9ada82f85cc13a1c3d6584416933b5d,
            0xf8c5308F80E459bb53d9EbE689854d9cBb2Caa6f, 0x40d4877fEDdc2bbAD31B1F5c33E724e33C5bc41B,
            0x64B67C4C176E78064E0470a062C83c17AE0FA779);
        m[5] = M("wSPCXx", 0x97ea32e1a52fc99d2a6beb5659ffccb38f5cfc14286de3ca90f09cdfb3814ccf,
            0x8e2eeD8b8B5E13Ea7BF38e50d7821d2C57309072, 0xdcBE41153A5105C6e5da97907cCc6fdb6EEEA7e1,
            0x54494E6Fb9eF83C18df10326cDb5b046E3D54Bd0);
        m[6] = M("wAAPLx", 0xcb1b79c79585050c0bec1b084f755d27dbe70dc7015a6f9b41191519f8026c61,
            0x943BF64D566c32A2Bcd41AC92FB63C111cC9De8f, 0x585Af97E05c0403a21B35664aE56Faa006F96A1C,
            0x363875dAB2910D1d7677a944EFE1BF5Be0c37E13);
        m[7] = M("wTSLAx", 0x4c9f59cd117fa58cc1e708deee2dd9ef08bdb537f870b1e61e5cfa2419a11445,
            0xc3FdBe3A68EE5dE461D30415a8165cf9Aefe1171, 0x6290DD1F38FEbAc7B85b9E317086E907303587c3,
            0xf35fE36ad2A24e8197A048135b3d1787b5665AB9);
    }

    function run() external returns (address[8] memory deployed) {
        require(msg.sender == DEPLOYER, "run with --sender 0x78a5955b433988198bccA2E8bdC671444798f809");
        address guardian = vm.envOr("GUARDIAN", DEPLOYER);
        Windows memory win = Windows({
            shut: vm.envOr("STALE_WHEN_SHUT", uint256(15 minutes)),
            open: vm.envOr("STALE_WHEN_OPEN", uint256(60 minutes)),
            offHours: vm.envOr("STALE_OFF_HOURS", uint256(4 hours)),
            maxPause: vm.envOr("MAX_PAUSE", uint256(120 hours))
        });
        M[8] memory m = _markets();
        _preflight(m);

        vm.startBroadcast();
        for (uint256 i; i < 8; ++i) {
            deployed[i] = address(
                new MarketHoursOracle(
                    IMorphoOracle(m[i].oracle),
                    IChainlinkFeed(m[i].feed),
                    IMarketClock(CLOCK),
                    m[i].wrapper,
                    guardian,
                    win.shut,
                    win.open,
                    win.offHours,
                    win.maxPause
                )
            );
        }
        vm.stopBroadcast();

        _readBack(m, deployed, guardian, win);
    }

    /// @dev Every pinned address must be what Morpho, the oracle and MarketClock say it is before anything is signed.
    function _preflight(M[8] memory m) internal view {
        require(DEPLOYER.balance > 0.0005 ether, "deployer has too little OKB for eight deployments");
        require(CLOCK.code.length > 0, "MarketClock has no code");
        for (uint256 i; i < 8; ++i) {
            (address loan, address coll, address oracle,,) = IMorphoParams(MORPHO).idToMarketParams(m[i].id);
            require(loan == USDC, string.concat(m[i].name, ": loan token is not USDC"));
            require(coll == m[i].wrapper, string.concat(m[i].name, ": collateral differs"));
            require(oracle == m[i].oracle, string.concat(m[i].name, ": oracle differs"));
            require(IBaseFeedOne(oracle).BASE_FEED_1() == m[i].feed, string.concat(m[i].name, ": feed differs"));
            (,,, bool registered) = IClockAssets(CLOCK).assets(m[i].wrapper);
            require(registered, string.concat(m[i].name, ": not registered in MarketClock"));
        }
    }

    function _readBack(M[8] memory m, address[8] memory deployed, address guardian, Windows memory win)
        internal
        view
    {
        console2.log("block / timestamp:", block.number, block.timestamp);
        console2.log("guardian:", guardian);
        console2.log("windows (s): shut / open / off-hours:", win.shut, win.open, win.offHours);
        console2.log("max pause (s):", win.maxPause);
        console2.log("market   oracle   verdict  feedAge(s)  regime");
        for (uint256 i; i < 8; ++i) {
            MarketHoursOracle o = MarketHoursOracle(deployed[i]);
            require(address(o).code.length > 0, "no code");
            require(address(o.BASE()) == m[i].oracle && address(o.FEED()) == m[i].feed, "base/feed");
            require(address(o.CLOCK()) == CLOCK && o.WRAPPER() == m[i].wrapper, "clock/wrapper");
            require(o.GUARDIAN() == guardian && !o.guardOff(), "guardian");
            require(
                o.STALE_WHEN_SHUT() == win.shut && o.STALE_WHEN_OPEN() == win.open
                    && o.STALE_OFF_HOURS() == win.offHours && o.MAX_PAUSE() == win.maxPause,
                "windows"
            );
            require(o.basePrice() == IMorphoOracle(m[i].oracle).price(), "basePrice is not the live answer");
            (MarketHoursOracle.Verdict v, uint256 age, IMarketClock.Regime r) = o.check();
            console2.log(m[i].name, deployed[i]);
            console2.log("   verdict / feedAge / regime:", uint8(v), age, uint8(r));
        }
    }
}
