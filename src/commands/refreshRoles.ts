import { updateDecorations } from "../events/updateDecorations";
import { loadRoles } from "../utils/utils";
import { roles } from "../activate";
import * as vscode from 'vscode';

export const refreshRoles = () => {
    // Force refresh all role library files
    loadRoles(true);

    // Debug: check loaded role data
    console.log('[RefreshRoles] Current role count:', roles.length);
    const rolesWithFixes = roles.filter(r => (r as any).fixes || (r as any).fixs);
    console.log('[RefreshRoles] Number of roles with fixes:', rolesWithFixes.length);
    if (rolesWithFixes.length > 0) {
        console.log('[RefreshRoles] Examples of roles with fixes:', rolesWithFixes.slice(0, 3).map(r => ({
            name: r.name,
            fixes: (r as any).fixes || (r as any).fixs
        })));
    }

    updateDecorations();
    // Brief notification (non-blocking)
    vscode.window.setStatusBarMessage('$(sync) Character/Vocabulary/Sensitive words library refreshed', 3000);
};
