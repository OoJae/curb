// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {ReopenOrders, IV3Factory} from "../src/ReopenOrders.sol";
import {IMarketClock} from "../src/interfaces/IMarketClock.sol";

/// The five markets Curb Check shows, in its order, so a market number means the same thing in both. Pools, feeds and
/// sides match web/src/data/check.ts, read from the chain on 29 Dec 2026.
abstract contract ReopenOrdersMarkets {
    address constant CLOCK = 0x160Dc415902971a7a9B5ade7f43005b36FE5B09b;
    /// Uniswap v3's factory on X Layer: it made all five pools (read 29 Dec 2026).
    address constant FACTORY = 0x4B2ab38DBF28D31D467aA8993f6c2585981D6804;
    address constant USDG_ = 0x4ae46a509F6b1D9056937BA4500cb143933D2dc8;
    address constant USDC_ = 0xB6CEceAB302E2E4948951eE7843FC24E92933061;

    function markets() internal pure returns (ReopenOrders.Market[] memory m) {
        m = new ReopenOrders.Market[](5);
        // wNVDAx, wTSLAx, wSPCXx, wSPYx, wQQQx
        m[0] = ReopenOrders.Market(0xa8ddb5Cd96b5222AFe198316E9A57CAA642850D5, USDG_, 0x2a2B11730C2b6d99a58034A869dd810D7300a7b2, 0x761FE3B4C1043862bB0c53F5fAAe19F159F6b303, false);
        m[1] = ReopenOrders.Market(0xc3FdBe3A68EE5dE461D30415a8165cf9Aefe1171, USDC_, 0x6A58944EEd3d2074E137Eb4e94b302FE4AF247a6, 0xf35fE36ad2A24e8197A048135b3d1787b5665AB9, false);
        m[2] = ReopenOrders.Market(0x8e2eeD8b8B5E13Ea7BF38e50d7821d2C57309072, USDG_, 0x535AabfAF9A6Fbc1A04317b98885706dc6Bf1650, 0x54494E6Fb9eF83C18df10326cDb5b046E3D54Bd0, false);
        m[3] = ReopenOrders.Market(0xE7E553Cd128F0011777323A0b44a7b96EA1CB540, USDG_, 0x07c40850D14064D20eB0AfDEf9574675392f2c11, 0xFf1Ad069D1500970e5f0e5375b011C24EA819950, false);
        m[4] = ReopenOrders.Market(0x4C1AE29c159838fC1b224636E28E086EB69101f7, USDC_, 0x2Bd90724ffc80ba22Ec7Af8CFd2B4b51Ff395b04, 0x70149e006a03dF3739B8C37E4d80145Dea4c09F6, true);
    }
}

/// NOT FOR MAINNET BEFORE AN OUTSIDE SECURITY REVIEW: buyers approve this contract to
/// spend their dollars. The constructor checks every pool, side, decimal and factory against the chain.
///
///   Dry run (no account, nothing signed):
///     forge script script/DeployReopenOrders.s.sol --rpc-url xlayer --sender 0x78a5955b433988198bccA2E8bdC671444798f809
///
/// MAX_ORDER_USD caps one order, in whole dollars (default 1000).
contract DeployReopenOrders is Script, ReopenOrdersMarkets {
    function run() external returns (ReopenOrders orders) {
        uint256 maxOrder = vm.envOr("MAX_ORDER_USD", uint256(1_000)) * 1e6;
        vm.startBroadcast();
        orders = new ReopenOrders(IMarketClock(CLOCK), IV3Factory(FACTORY), maxOrder, markets());
        vm.stopBroadcast();
        console2.log("ReopenOrders", address(orders));
        console2.log("largest order, dollars", maxOrder / 1e6);
        console2.log("markets", orders.marketCount());
    }
}
