// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ReferenceVault} from "../src/reference/ReferenceVault.sol";
import {DepthHandoffFixture} from "./utils/DepthHandoffFixture.sol";

contract ReferenceVaultTest is DepthHandoffFixture {
    ReferenceVault internal vault;

    function setUp() public override {
        super.setUp();
        vault = newVault("vault");
    }

    function test_depositsArePaidFromTheVaultAndWithdrawalsGoToTheOwner() public {
        address owner = ownerOf[vault];
        uint256 vault0 = balance0(address(vault));
        uint256 vault1 = balance1(address(vault));

        deposit(vault, 150e18);
        assertEq(liquidityOf(vault), 150e18);
        assertLt(balance0(address(vault)), vault0);
        assertLt(balance1(address(vault)), vault1);
        assertEq(balance0(owner), 0);

        withdraw(vault, 150e18);
        assertEq(liquidityOf(vault), 0);
        assertGt(balance0(owner), 0);
        assertGt(balance1(owner), 0);
    }

    function test_onlyTheOwnerOperatesTheVault() public {
        vm.startPrank(makeAddr("stranger"));
        vm.expectRevert(ReferenceVault.NotOwner.selector);
        vault.deposit(key, LOWER, UPPER, 1e18, SALT);
        vm.expectRevert(ReferenceVault.NotOwner.selector);
        vault.withdraw(key, LOWER, UPPER, 1e18, SALT);
        vm.expectRevert(ReferenceVault.NotOwner.selector);
        vault.accept(1, SALT);
        vm.expectRevert(ReferenceVault.NotOwner.selector);
        vault.recenter(1, SALT);
        vm.expectRevert(ReferenceVault.NotOwner.selector);
        vault.requestExit(1);
        vm.expectRevert(ReferenceVault.NotOwner.selector);
        vault.takeOver(1, SALT);
        vm.expectRevert(ReferenceVault.NotOwner.selector);
        vault.claim(1);
        vm.stopPrank();
    }

    function test_onlyThePoolManagerCanCallBack() public {
        vm.expectRevert(ReferenceVault.NotPoolManager.selector);
        vault.unlockCallback("");
    }
}
