// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {MulDiv} from "../../src/lib/MulDiv.sol";
import {IERC20} from "../../src/interfaces/IERC20.sol";

interface IV3SwapCb {
    function uniswapV3SwapCallback(int256, int256, bytes calldata) external;
}

interface IV3MintCb {
    function uniswapV3MintCallback(uint256, uint256, bytes calldata) external;
}

/// @notice A pool that actually prices: concentrated liquidity, a 0.05% fee and a time-weighted tick average, with
///         Uniswap v3's function names. MockV3Pool pays out a number the test chose, so it cannot show what moving the
///         price costs or earns. Written for tests only: exact input only, positions are looped over instead of kept
///         in a bitmap, and fees stay in the pool (so a liquidity provider's profit here is understated).
contract SimV3Pool {
    uint256 internal constant Q96 = 1 << 96;
    uint256 internal constant Q120 = 1 << 120;

    struct Position {
        address owner;
        int24 lo;
        int24 hi;
        uint128 liquidity;
    }

    /// `cumulative` is the tick-seconds up to `at`; `tick` is the pool's tick from `at` on.
    struct Point {
        uint32 at;
        int56 cumulative;
        int24 tick;
    }

    address public immutable factory;
    address public immutable token0;
    address public immutable token1;
    uint24 public constant fee = 500;
    uint160 public sqrtP;
    int24 public tick;
    bool public unlocked = true;
    Position[] public positions;
    Point[] public points;

    constructor(address f, address t0, address t1, int24 startTick) {
        (factory, token0, token1) = (f, t0, t1);
        (tick, sqrtP) = (startTick, sqrtAt(startTick));
        points.push(Point(uint32(block.timestamp), 0, startTick));
    }

    modifier lock() {
        require(unlocked, "LOK");
        unlocked = false;
        _;
        unlocked = true;
    }

    // --- prices --------------------------------------------------------------------------------------------

    /// sqrt(1.0001 ^ t) in Q96, by repeated squaring in Q120.
    function sqrtAt(int24 t) public pure returns (uint160) {
        uint256 n = uint256(uint24(t < 0 ? -t : t));
        uint256 b = 1329294455523253195524110541733509206; // sqrt(1.0001) * 2^120
        uint256 r = Q120;
        for (; n != 0; n >>= 1) {
            if (n & 1 != 0) r = MulDiv.mulDiv(r, b, Q120);
            b = MulDiv.mulDiv(b, b, Q120);
        }
        if (t < 0) r = MulDiv.mulDiv(Q120, Q120, r);
        return uint160(r >> 24);
    }

    function _tickAt(uint160 s) internal pure returns (int24) {
        int24 lo = -887272;
        int24 hi = 887272;
        while (lo < hi) {
            int24 mid = lo + (hi - lo + 1) / 2;
            if (sqrtAt(mid) <= s) lo = mid;
            else hi = mid - 1;
        }
        return lo;
    }

    function _amount0(uint256 l, uint256 a, uint256 b) internal pure returns (uint256) {
        return MulDiv.mulDiv(MulDiv.mulDiv(l, Q96, a), b - a, b);
    }

    function _amount1(uint256 l, uint256 a, uint256 b) internal pure returns (uint256) {
        return MulDiv.mulDiv(l, b - a, Q96);
    }

    function liquidity() public view returns (uint128) {
        return _liquidityAt(sqrtP, false);
    }

    /// Liquidity in range at a price; for a falling price sitting exactly on an edge, the range below it.
    function _liquidityAt(uint160 s, bool falling) internal view returns (uint128 l) {
        for (uint256 i; i < positions.length; ++i) {
            Position storage p = positions[i];
            (uint160 a, uint160 b) = (sqrtAt(p.lo), sqrtAt(p.hi));
            if (falling ? (s > a && s <= b) : (s >= a && s < b)) l += p.liquidity;
        }
    }

    function _nextEdge(uint160 s, bool falling, uint160 limit) internal view returns (uint160 e) {
        e = limit;
        for (uint256 i; i < positions.length; ++i) {
            uint160[2] memory x = [sqrtAt(positions[i].lo), sqrtAt(positions[i].hi)];
            for (uint256 j; j < 2; ++j) {
                if (falling ? (x[j] < s && x[j] > e) : (x[j] > s && x[j] < e)) e = x[j];
            }
        }
    }

    // --- the oracle ----------------------------------------------------------------------------------------

    /// As Uniswap does: at most one point a second, holding the tick from BEFORE this block's first trade.
    function _write(int24 newTick) internal {
        Point storage last = points[points.length - 1];
        if (last.at != uint32(block.timestamp)) {
            int56 c = last.cumulative + int56(last.tick) * int56(uint56(uint32(block.timestamp) - last.at));
            points.push(Point(uint32(block.timestamp), c, newTick));
        } else {
            last.tick = newTick;
        }
    }

    function observe(uint32[] calldata ago) external view returns (int56[] memory c, uint160[] memory l) {
        c = new int56[](ago.length);
        l = new uint160[](ago.length);
        for (uint256 i; i < ago.length; ++i) {
            uint32 t = uint32(block.timestamp) - ago[i];
            uint256 k = points.length;
            while (k != 0 && points[k - 1].at > t) --k;
            require(k != 0, "OLD");
            Point storage p = points[k - 1];
            c[i] = p.cumulative + int56(p.tick) * int56(uint56(t - p.at));
        }
    }

    function slot0() external view returns (uint160, int24, uint16, uint16, uint16, uint8, bool) {
        return (sqrtP, tick, 0, 1801, 1801, 0, unlocked);
    }

    // --- trading -------------------------------------------------------------------------------------------

    function swap(address to, bool zeroForOne, int256 amount, uint160 limit, bytes calldata data)
        external
        lock
        returns (int256 d0, int256 d1)
    {
        require(amount > 0, "exact input only");
        uint256 left = uint256(amount);
        uint256 out;
        uint160 s = sqrtP;
        while (left != 0 && s != limit) {
            uint256 l = _liquidityAt(s, zeroForOne);
            uint160 e = _nextEdge(s, zeroForOne, limit);
            if (l == 0) {
                s = e;
                continue;
            }
            uint256 need = zeroForOne ? _amount0(l, e, s) : _amount1(l, s, e);
            uint256 net = left * (1e6 - fee) / 1e6;
            uint160 n;
            if (net >= need) {
                n = e;
                left -= MulDiv.mulDiv(need, 1e6, 1e6 - fee);
            } else {
                n = zeroForOne
                    ? uint160(MulDiv.mulDiv(l * Q96, s, l * Q96 + net * s))
                    : uint160(uint256(s) + MulDiv.mulDiv(net, Q96, l));
                left = 0;
            }
            out += zeroForOne ? _amount1(l, n, s) : _amount0(l, s, n);
            s = n;
        }
        sqrtP = s;
        int24 t = _tickAt(s);
        if (t != tick) {
            _write(t);
            tick = t;
        }
        uint256 paid = uint256(amount) - left;
        (d0, d1) = zeroForOne ? (int256(paid), -int256(out)) : (-int256(out), int256(paid));
        address tin = zeroForOne ? token0 : token1;
        IERC20(zeroForOne ? token1 : token0).transfer(to, out);
        uint256 before = IERC20(tin).balanceOf(address(this));
        IV3SwapCb(msg.sender).uniswapV3SwapCallback(d0, d1, data);
        require(IERC20(tin).balanceOf(address(this)) >= before + paid, "IIA");
    }

    function _owed(int24 lo, int24 hi, uint128 l) internal view returns (uint256 a0, uint256 a1) {
        (uint256 a, uint256 b, uint256 s) = (sqrtAt(lo), sqrtAt(hi), sqrtP);
        if (s < b) a0 = _amount0(l, s < a ? a : s, b);
        if (s > a) a1 = _amount1(l, a, s > b ? b : s);
    }

    function mint(address owner, int24 lo, int24 hi, uint128 l, bytes calldata data)
        external
        lock
        returns (uint256 a0, uint256 a1)
    {
        (a0, a1) = _owed(lo, hi, l);
        (a0, a1) = (a0 + 1, a1 + 1);
        positions.push(Position(owner, lo, hi, l));
        uint256 b0 = IERC20(token0).balanceOf(address(this));
        uint256 b1 = IERC20(token1).balanceOf(address(this));
        IV3MintCb(msg.sender).uniswapV3MintCallback(a0, a1, data);
        require(IERC20(token0).balanceOf(address(this)) >= b0 + a0 && IERC20(token1).balanceOf(address(this)) >= b1 + a1, "M");
    }

    /// Takes the whole position and pays it out at once; `collect` is then a no-op.
    function burn(int24 lo, int24 hi, uint128 l) external lock returns (uint256 a0, uint256 a1) {
        for (uint256 i; i < positions.length; ++i) {
            Position storage p = positions[i];
            if (p.owner == msg.sender && p.lo == lo && p.hi == hi && p.liquidity == l) {
                (a0, a1) = _owed(lo, hi, l);
                positions[i] = positions[positions.length - 1];
                positions.pop();
                IERC20(token0).transfer(msg.sender, a0);
                IERC20(token1).transfer(msg.sender, a1);
                return (a0, a1);
            }
        }
        revert("no position");
    }

    function collect(address, int24, int24, uint128, uint128) external pure returns (uint128, uint128) {
        return (0, 0);
    }
}
