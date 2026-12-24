// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @title BaseAddresses: the third-party contracts Poincaré uses on Base mainnet (chain 8453)
/// @notice Retrieved 2026-12-24 from Uniswap's v4 deployments page
///         (developers.uniswap.org/docs/protocols/v4/deployments), Circle's USDC address page and
///         Base's contract addresses page. Mirrors deployments/base-uniswap.json; test/BaseDeploy.t.sol
///         checks the two agree and that the PoolManager is the one hookmate's AddressConstants gives
///         for 8453. Uniswap lists the PoolManager lower-case; this is its EIP-55 checksum.
///
///         NOT here, on purpose: hookmate's `getV4SwapRouterAddress(8453)`
///         (0x15c40591096E938FE2A62515A7f4B8f4349D1DEE). It is the router of finding F-2 and must not
///         be used by the app, the SDK or PoincareDCA; the Base router is a PoincareRouter deployed by
///         script/DeployPoincareBase.s.sol.
library BaseAddresses {
    uint256 internal constant CHAIN_ID = 8453;

    address internal constant POOL_MANAGER = 0x498581fF718922c3f8e6A244956aF099B2652b2b;
    address internal constant POSITION_MANAGER = 0x7C5f5A4bBd8fD63184577525326123B519429bDc;
    address internal constant STATE_VIEW = 0xA3c0c9b65baD0b08107Aa264b0f3dB444b867A71;
    address internal constant QUOTER = 0xE1A6C5803e3c44368b171BD680c7D32dfc92CA47;
    address internal constant UNIVERSAL_ROUTER = 0x6fF5693b99212Da76ad316178A184AB56D299b43;
    address internal constant UNIVERSAL_ROUTER_2_1_2 = 0xd6145b2D3F379919E8CdEda7B97e37c4b2Ca9c40;
    address internal constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;

    /// @dev Native USDC (Circle), 6 decimals.
    address internal constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    /// @dev WETH9 predeploy, 18 decimals.
    address internal constant WETH = 0x4200000000000000000000000000000000000006;

    /// @dev Recorded only so tests can assert nothing in the Base flow resolves to it.
    address internal constant HOOKMATE_V4_ROUTER_DO_NOT_USE = 0x15c40591096E938FE2A62515A7f4B8f4349D1DEE;
}
