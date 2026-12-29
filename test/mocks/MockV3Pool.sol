// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {MockERC20} from "./MockERC20.sol";

interface ISwapCallback {
    function uniswapV3SwapCallback(int256, int256, bytes calldata) external;
}

contract MockFeed {
    uint8 public decimals = 8;
    int256 public answer;
    uint256 public updatedAt;

    function set(int256 a, uint256 t) external { (answer, updatedAt) = (a, t); }
    function setDecimals(uint8 d) external { decimals = d; }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (1, answer, updatedAt, updatedAt, 1);
    }
}

contract MockV3Factory {
    mapping(address => mapping(address => mapping(uint24 => address))) public getPool;

    function set(address a, address b, uint24 fee, address pool) external { getPool[a][b][fee] = pool; }
}

/// @notice A Uniswap v3 pool reduced to what ReopenOrders sees: it pays out `out` stock tokens, asks for its money
///         in the callback, and checks it was paid. Each `mode` is a way a pool, or someone posing as one, could
///         misbehave.
contract MockV3Pool {
    enum Mode { HONEST, PARTIAL, ASK_MORE, NO_CALLBACK, TWICE, REENTER, WRONG_CALLER }

    address public factory;
    address public token0;
    address public token1;
    uint24 public fee = 500;
    uint256 public out;
    int24 public spotTick;
    int24 public meanTick;
    Mode public mode;
    bytes public reenter;
    address public reenterVia;
    int24 public tickAfterSwap;
    bool public movesTick;
    bool public noHistory;
    bytes public reenterResult;

    constructor(address f, address t0, address t1) { (factory, token0, token1) = (f, t0, t1); }

    function setOut(uint256 o) external { out = o; }
    function setTicks(int24 spot, int24 mean) external { (spotTick, meanTick) = (spot, mean); }
    function setTickAfterSwap(int24 t) external { (tickAfterSwap, movesTick) = (t, true); }
    function setNoHistory(bool v) external { noHistory = v; }
    function setMode(Mode m) external { mode = m; }
    function setReenter(bytes calldata d) external { (mode, reenter) = (Mode.REENTER, d); }
    function setReenterVia(address via, bytes calldata d) external { (mode, reenter, reenterVia) = (Mode.REENTER, d, via); }

    function slot0() external view returns (uint160, int24, uint16, uint16, uint16, uint8, bool) {
        return (0, spotTick, 0, 100, 100, 0, true);
    }

    function observe(uint32[] calldata ago) external view returns (int56[] memory c, uint160[] memory l) {
        require(!noHistory, "OLD");
        c = new int56[](ago.length);
        l = new uint160[](ago.length);
        for (uint256 i; i < ago.length; ++i) c[i] = int56(1e9) - int56(meanTick) * int56(uint56(ago[i]));
    }

    function swap(address to, bool zeroForOne, int256 amount, uint160, bytes calldata data) external returns (int256, int256) {
        (address tin, address tout) = zeroForOne ? (token0, token1) : (token1, token0);
        MockERC20(tout).transfer(to, out);
        if (movesTick) spotTick = tickAfterSwap;
        int256 owed = amount;
        if (mode == Mode.PARTIAL) owed = amount / 2;
        if (mode == Mode.ASK_MORE) owed = amount + 1;
        (int256 d0, int256 d1) = zeroForOne ? (owed, -int256(out)) : (-int256(out), owed);
        uint256 before = MockERC20(tin).balanceOf(address(this));
        if (mode == Mode.REENTER) {
            (bool ok, bytes memory ret) = (reenterVia == address(0) ? msg.sender : reenterVia).call(reenter);
            reenterResult = abi.encode(ok, ret);
        }
        if (mode != Mode.NO_CALLBACK) ISwapCallback(msg.sender).uniswapV3SwapCallback(d0, d1, data);
        if (mode == Mode.TWICE) ISwapCallback(msg.sender).uniswapV3SwapCallback(d0, d1, data);
        require(MockERC20(tin).balanceOf(address(this)) >= before + uint256(owed), "IIA");
        return (d0, d1);
    }
}
