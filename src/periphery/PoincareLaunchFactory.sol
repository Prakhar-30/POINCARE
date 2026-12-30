// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";

import {PoincareHook} from "../PoincareHook.sol";
import {PoincareLaunchConfig} from "./PoincareLaunchConfig.sol";

/// @title PoincareLaunchFactory: Poincaré pools for newly launched tokens
/// @notice Anyone can open the one Poincaré pool of a listed token against a listed quote (ETH,
///         WETH, a dollar stablecoin), then add liquidity to it like any Poincaré pool. Every pool
///         runs the launch configuration, fixed at creation.
///
///         The factory owns every pool's hook and holds no funds. Through it, governance (the
///         owner, meant to be a timelock behind a multisig) sets the protocol cut and recipient,
///         and the guardian (meant to be the multisig) lists tokens and can pause a pool in an
///         emergency; resuming one takes governance. Neither can touch pricing or LP funds, and
///         withdrawals are never paused: the hook enforces both. Listing keeps tokens the hook
///         cannot account for (fee-on-transfer, rebasing) and impostors out of pools that carry
///         the Poincaré name.
contract PoincareLaunchFactory is Ownable2Step {
    /// @dev What `createPool` deploys: the hook's creation code, in pieces because it is larger
    ///      than one contract may be (EIP-170), each behind a STOP byte so a call to it does
    ///      nothing. Written once by the constructor; keeps this contract small.
    address[] public blueprints;
    IPoolManager public immutable poolManager;

    address public guardian;
    /// @dev Protocol cut applied to each new pool; existing pools via `setRevenue`.
    address public protocolRecipient;
    uint16 public spreadShareBps;
    uint16 public feeShareBps;

    mapping(address token => bool) public listed;
    mapping(Currency quote => bool) public isQuote;
    /// @dev Keyed by the sorted pair, so an asset that is both a token and a quote gets one pool.
    mapping(Currency currency0 => mapping(Currency currency1 => PoincareHook)) private _poolOf;
    mapping(PoincareHook => bool) public isPool;
    PoincareHook[] private _pools;
    /// @dev Every token and quote ever allowed, in order, so a client can enumerate them; `listed`
    ///      and `isQuote` say which still are. An entry repeats after a removal and re-adding.
    address[] private _tokens;
    Currency[] private _quotes;

    uint256 private constant PIECE = 24_575; // EIP-170 limit minus the STOP byte
    uint160 private constant SQRT_PRICE_1_1 = 79228162514264337593543950336;
    int24 private constant TICK_SPACING = 60;
    uint16 private constant MAX_SHARE_BPS = 2_500; // the hook's MAX_PROTOCOL_SHARE_BPS

    event PoolCreated(address indexed token, Currency indexed quote, PoincareHook hook, address creator);
    event Listed(address indexed token, bool listed);
    event QuoteSet(Currency indexed quote, bool allowed);
    event GuardianSet(address indexed guardian);
    event DefaultRevenueSet(address indexed recipient, uint16 spreadShareBps, uint16 feeShareBps);

    modifier onlyGuardianOrOwner() {
        require(msg.sender == guardian || msg.sender == owner(), "not guardian");
        _;
    }

    constructor(IPoolManager poolManager_, address owner_) Ownable(owner_) {
        poolManager = poolManager_;
        bytes memory code = type(PoincareHook).creationCode;
        for (uint256 at; at < code.length; at += PIECE) {
            blueprints.push(_store(code, at, at + PIECE < code.length ? PIECE : code.length - at));
        }
    }

    /// @dev Deploy a contract whose code is a STOP byte followed by `len` bytes of `code` from `at`.
    function _store(bytes memory code, uint256 at, uint256 len) private returns (address b) {
        // PUSH2 len+1, DUP1, PUSH1 10, RETURNDATASIZE, CODECOPY, RETURNDATASIZE, RETURN, STOP: the
        // 11-byte header returns everything after its first 10 bytes as the deployed code
        bytes memory init = abi.encodePacked(hex"61", uint16(len + 1), hex"80600a3d393df300", new bytes(len));
        assembly ("memory-safe") {
            mcopy(add(init, 0x2b), add(add(code, 0x20), at), len)
            b := create(0, add(init, 0x20), mload(init))
        }
        require(b != address(0), "blueprint");
    }

    // ------------------------------------------------------------------ pools

    /// @notice Deploy and initialize the Poincaré pool of `token` against `quote`. `salt` must give
    ///         a hook address carrying Poincaré's permission flags; find it off chain against
    ///         `initCodeHash`. Liquidity is added to the hook directly afterwards; the first
    ///         deposit sets the price.
    function createPool(address token, Currency quote, bytes32 salt) external returns (PoincareHook hook) {
        require(listed[token] && isQuote[quote], "not listed");
        PoolKey memory key = _key(token, quote);
        require(address(_poolOf[key.currency0][key.currency1]) == address(0), "pool exists");
        bytes memory init = _initCode(key);
        assembly ("memory-safe") {
            hook := create2(0, add(init, 0x20), mload(init), salt)
        }
        require(address(hook) != address(0), "deploy");
        _poolOf[key.currency0][key.currency1] = hook;
        isPool[hook] = true;
        _pools.push(hook);

        key.hooks = IHooks(address(hook));
        poolManager.initialize(key, SQRT_PRICE_1_1); // pricing runs off reserves; the start is cosmetic
        if (protocolRecipient != address(0)) {
            hook.setProtocolRecipient(protocolRecipient);
            hook.setProtocolShares(spreadShareBps, feeShareBps);
        }
        emit PoolCreated(token, quote, hook, msg.sender);
    }

    /// @notice keccak256 of the creation code `createPool` deploys for this pair: the hook address
    ///         for `salt` is the last 20 bytes of keccak256(0xff, this, salt, initCodeHash).
    function initCodeHash(address token, Currency quote) external view returns (bytes32) {
        return keccak256(_initCode(_key(token, quote)));
    }

    /// @notice The pool of a pair, whichever side is passed as the token.
    function poolOf(address token, Currency quote) external view returns (PoincareHook) {
        PoolKey memory key = _key(token, quote);
        return _poolOf[key.currency0][key.currency1];
    }

    function pools() external view returns (PoincareHook[] memory) {
        return _pools;
    }

    function tokens() external view returns (address[] memory) {
        return _tokens;
    }

    function quotes() external view returns (Currency[] memory) {
        return _quotes;
    }

    function _key(address token, Currency quote) private pure returns (PoolKey memory) {
        Currency t = Currency.wrap(token);
        (Currency c0, Currency c1) = t < quote ? (t, quote) : (quote, t);
        return PoolKey(c0, c1, LPFeeLibrary.DYNAMIC_FEE_FLAG, TICK_SPACING, IHooks(address(0)));
    }

    /// @dev The hook's creation code (the blueprints minus their STOP bytes) and constructor
    ///      arguments: the launch configuration, this pool's key, and this factory as initializer
    ///      and owner.
    function _initCode(PoolKey memory key) private view returns (bytes memory code) {
        uint256 n = blueprints.length;
        for (uint256 i; i < n; ++i) {
            address b = blueprints[i];
            bytes memory piece = new bytes(b.code.length - 1);
            assembly ("memory-safe") {
                extcodecopy(b, add(piece, 0x20), 1, mload(piece))
            }
            code = bytes.concat(code, piece);
        }
        return
            bytes.concat(code, abi.encode(poolManager, PoincareLaunchConfig.forChain(block.chainid), key, address(this), address(this)));
    }

    // ------------------------------------------------------------------ admin

    function setListed(address token, bool listed_) external onlyGuardianOrOwner {
        if (listed_ && !listed[token]) _tokens.push(token);
        listed[token] = listed_;
        emit Listed(token, listed_);
    }

    /// @notice The guardian can stop a pool at once; resuming takes the owner, as on the hook.
    function setPaused(PoincareHook hook, bool paused) external {
        require(msg.sender == owner() || (paused && msg.sender == guardian), "not guardian");
        require(isPool[hook], "not a pool");
        hook.setPaused(paused);
    }

    function setQuote(Currency quote, bool allowed) external onlyOwner {
        if (allowed && !isQuote[quote]) _quotes.push(quote);
        isQuote[quote] = allowed;
        emit QuoteSet(quote, allowed);
    }

    function setGuardian(address guardian_) external onlyOwner {
        guardian = guardian_;
        emit GuardianSet(guardian_);
    }

    /// @notice The cut new pools start with. A zero recipient leaves new pools without one. Capped
    ///         here as the hook caps it, so a bad value cannot make `createPool` revert.
    function setDefaultRevenue(address recipient, uint16 spreadBps, uint16 feeBps) external onlyOwner {
        require(spreadBps <= MAX_SHARE_BPS && feeBps <= MAX_SHARE_BPS, "share cap");
        protocolRecipient = recipient;
        spreadShareBps = spreadBps;
        feeShareBps = feeBps;
        emit DefaultRevenueSet(recipient, spreadBps, feeBps);
    }

    /// @notice Set the cut and recipient of existing pools; the hook caps each share at 25%. What
    ///         the old recipient earned is paid out first. A recipient that rejects the payout
    ///         cannot block its own replacement.
    function setRevenue(PoincareHook[] calldata hooks, address recipient, uint16 spreadBps, uint16 feeBps)
        external
        onlyOwner
    {
        for (uint256 i; i < hooks.length; ++i) {
            require(isPool[hooks[i]], "not a pool");
            if (hooks[i].protocolRecipient() != address(0)) {
                try hooks[i].collectProtocolRevenue() {} catch {}
            }
            hooks[i].setProtocolRecipient(recipient);
            hooks[i].setProtocolShares(spreadBps, feeBps);
        }
    }

    /// @dev Every pool's hook is owned here; giving that up would strand them.
    function renounceOwnership() public pure override {
        revert("renounce disabled");
    }
}
