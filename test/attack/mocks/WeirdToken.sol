// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @notice A configurable non-standard ERC-20 for attack tests. Modes can be switched at any
///         time (a "dormant" fee switch, a USDC-style pause and blacklist, ...).
///         - feeBps:       fee-on-transfer, burned from the amount the recipient gets
///         - returnFalse:  a failing transfer returns false instead of reverting
///         - revertOnZero: a zero-amount transfer reverts
///         - paused:       every transfer reverts
///         - blacklisted:  transfers from or to a listed address revert
contract WeirdToken {
    string public name = "Weird";
    string public symbol = "WRD";
    uint8 public immutable decimals;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    uint256 public feeBps;
    bool public returnFalse;
    bool public revertOnZero;
    bool public paused;
    mapping(address => bool) public blacklisted;

    constructor(uint8 d) {
        decimals = d;
    }

    function setFee(uint256 b) external { feeBps = b; }
    function setReturnFalse(bool v) external { returnFalse = v; }
    function setRevertOnZero(bool v) external { revertOnZero = v; }
    function setPaused(bool v) external { paused = v; }
    function setBlacklisted(address a, bool v) external { blacklisted[a] = v; }

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
        totalSupply += amount;
    }

    function approve(address s, uint256 a) external returns (bool) {
        require(!paused, "paused");
        allowance[msg.sender][s] = a;
        return true;
    }

    function transfer(address to, uint256 a) external returns (bool) {
        return _move(msg.sender, to, a);
    }

    function transferFrom(address from, address to, uint256 a) external returns (bool) {
        uint256 al = allowance[from][msg.sender];
        if (al < a) {
            if (returnFalse) return false;
            revert("allowance");
        }
        if (al != type(uint256).max) allowance[from][msg.sender] = al - a;
        return _move(from, to, a);
    }

    function _move(address from, address to, uint256 a) internal returns (bool) {
        require(!paused, "paused");
        require(!blacklisted[from] && !blacklisted[to], "blacklisted");
        if (a == 0 && revertOnZero) revert("zero");
        if (balanceOf[from] < a) {
            if (returnFalse) return false;
            revert("balance");
        }
        balanceOf[from] -= a;
        uint256 fee = a * feeBps / 10_000;
        balanceOf[to] += a - fee;
        totalSupply -= fee;
        return true;
    }
}
