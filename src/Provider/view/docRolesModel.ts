import * as vscode from 'vscode';
import { isHugeFile, getSupportedLanguages, getSupportedExtensions } from '../../utils/utils';
import { getEffectiveDocumentSync } from '../../context/previewRedirect';
import { getEffectiveCommentDocumentSync, onDidChangeActiveCommentPanel } from '../../context/commentRedirect';
import { getDocumentRoleOccurrences } from '../../context/documentRolesCache';
import { onDidUpdateDecorations } from '../../events/updateDecorations';
import { Role } from '../../extension';


const UNGROUPED = '(Ungrouped)';

export interface RoleHierarchyTypeGroup { type: string; roles: Role[]; }
export interface RoleHierarchyAffiliationGroup { affiliation: string; types: RoleHierarchyTypeGroup[]; }

// Allowed schemes for scanning
const ALLOWED_SCHEMES = new Set(['file', 'untitled', 'andrea-outline']);

// Unified extension retrieval (prioritize fileName, fall back to uri.path)
function getDocExtension(doc: vscode.TextDocument): string {
    const s = (doc.fileName || doc.uri.path || '').toLowerCase();
    const m = s.match(/\.([a-z0-9_\-]+)$/);
    return m ? m[1] : '';
}

// Consistent with Hover: only participate in construction if scheme is allowed and language/extension is supported
function isDocSupportedForRoles(doc: vscode.TextDocument): boolean {
    if (!ALLOWED_SCHEMES.has(doc.uri.scheme)) {return false;}

    const langs = getSupportedLanguages();
    if (langs.includes(doc.languageId)) {return true;}

    const exts = new Set(getSupportedExtensions().map(e => e.toLowerCase()));
    const ext = getDocExtension(doc);
    return exts.has(ext);
}



class DocumentRolesModel {
    private static _instance: DocumentRolesModel | undefined;
    static get instance(): DocumentRolesModel { return this._instance ??= new DocumentRolesModel(); }

    private _onDidChange = new vscode.EventEmitter<void>();
    readonly onDidChange = this._onDidChange.event;

    private lastDocUri: string | undefined;
    private lastVersion: number | undefined;
    private cachedHierarchy: RoleHierarchyAffiliationGroup[] = [];
    private rebuildScheduled = false; // Fallback mechanism (for extreme cases)
    private pendingAsync = new Set<string>(); // Documents currently undergoing asynchronous matching

    private constructor() {
        // Listen for decoration refresh completion: indicates latest role hit cache is written and model can be rebuilt directly
        onDidUpdateDecorations(e => {
            const active = this.getEffectiveDocument();
            if (!active) { return; }
            if (e.uri.toString() === active.uri.toString()) {
                const changed = this.rebuild(true);
                if (changed) { this._onDidChange.fire(); }
            }
        });
        // Still listen for active switch (avoiding first entry before decoration triggers)
        vscode.window.onDidChangeActiveTextEditor(() => this.scheduleRebuild());

        // Listen for comment panel state changes
        onDidChangeActiveCommentPanel(() => this.scheduleRebuild());

        // Listen for role display configuration changes
        vscode.workspace.onDidChangeConfiguration(e => {
            if (e.affectsConfiguration('AndreaNovelHelper.docRoles')) {
                const changed = this.rebuild(true);
                if (changed) { this._onDidChange.fire(); }
            }
        });
    }

    private scheduleRebuild() {
    if (this.rebuildScheduled) { return; }
        this.rebuildScheduled = true;
        setTimeout(() => {
            this.rebuildScheduled = false;
            const changed = this.rebuild();
            if (changed) { this._onDidChange.fire(); }
        }, 120); // debounce
    }

    forceRefresh() {
        const changed = this.rebuild(true);
        if (changed) { this._onDidChange.fire(); }
    }

    getHierarchy(): RoleHierarchyAffiliationGroup[] {
        const active = this.getEffectiveDocument();
        if (!active) { return []; }
        if (active.uri.toString() !== this.lastDocUri || active.version !== this.lastVersion) {
            this.rebuild();
        }
        return this.cachedHierarchy;
    }

    /** Get effective document: prioritize document bound to comment panel, then preview panel, and finally active editor */
    private getEffectiveDocument(): vscode.TextDocument | undefined {
        return getEffectiveCommentDocumentSync() ?? getEffectiveDocumentSync() ?? vscode.window.activeTextEditor?.document;
    }

    private rebuild(force = false): boolean {
        const active = this.getEffectiveDocument();
        if (!active) {
            if (this.cachedHierarchy.length) {
                this.cachedHierarchy = [];
                this.lastDocUri = undefined; this.lastVersion = undefined;
                return true;
            }
            return false;
        }
        const uriStr = active.uri.toString();
        if (!force && uriStr === this.lastDocUri && active.version === this.lastVersion) {
            return false;
        }
        this.lastDocUri = uriStr;
        this.lastVersion = active.version;
        this.cachedHierarchy = this.buildFromDocument(active);
        return true;
    }

    private buildFromDocument(doc: vscode.TextDocument): RoleHierarchyAffiliationGroup[] {
        // Use user-defined supportedFileTypes instead of hardcoded markdown/plaintext
        const supported = getSupportedLanguages();
        if (!isDocSupportedForRoles(doc)) {return [];}
        if (!supported.includes(doc.languageId)) {
            // Fallback: some JSON5 plugin language IDs might not be json5, but if extension is .json5 and user allowed json5
            const lower = doc.fileName.toLowerCase();
            if (!(lower.endsWith('.json5') && supported.includes('json5'))) {
                return [];
            }
        }
        try {
            const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper');
            const hugeTh = cfg.get<number>('hugeFile.thresholdBytes', 50*1024)!;
            if (isHugeFile(doc, hugeTh)) {
                console.warn('[DocRolesModel] skip huge file', doc.uri.fsPath, 'sizeApprox>', hugeTh);
                return [];
            }
        } catch {/* ignore */}
        const occ = getDocumentRoleOccurrences(doc);
        const seen = new Set<Role>();
        if (occ) {
            for (const r of occ.keys()) { seen.add(r); }
        }
        // Synchronous phase: build hierarchy only using known (cached) results (empty if none)
        if (seen.size === 0) { return []; }
        return this.hierarchyFromSeen(seen);
    }

    private hierarchyFromSeen(seen: Set<Role>): RoleHierarchyAffiliationGroup[] {
        const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper');
        const groupBy = cfg.get<string>('docRoles.groupBy', 'affiliation');
        const respectAffiliation = cfg.get<boolean>('docRoles.respectAffiliation', true);
        const respectType = cfg.get<boolean>('docRoles.respectType', true);
        const primaryGroup = cfg.get<string>('docRoles.primaryGroup', 'affiliation');
    const useCustomGroups = cfg.get<boolean>('docRoles.useCustomGroups', false);
    const customGroups = cfg.get<any[]>('docRoles.customGroups', []);

        if (groupBy === 'none') {
            // No grouping: display all roles flattened
            const roles = Array.from(seen);
            roles.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' }));
            return [{
                affiliation: 'All Roles',
                types: [{ type: '', roles }]
            }];
        }

        // If custom grouping is enabled
        if (useCustomGroups && customGroups.length > 0) {
            return this.buildCustomGroups(seen, customGroups, respectAffiliation, respectType);
        }

        const affMap = new Map<string, Map<string, Role[]>>();

        for (const r of seen) {
            let firstKey: string = '';
            let secondKey: string = '';

            if (groupBy === 'type') {
                // Group by type
                firstKey = r.type || 'unknown';
                secondKey = respectAffiliation ? (r.affiliation?.trim() || UNGROUPED) : '';
            } else if (groupBy === 'affiliation') {
                // Group by affiliation (default)
                if (respectAffiliation) {
                    // When respecting affiliation, use primaryGroup to determine the first level of grouping
                    if (primaryGroup === 'type') {
                        firstKey = r.type || 'unknown';
                        secondKey = respectType ? (r.affiliation?.trim() || UNGROUPED) : '';
                    } else {
                        firstKey = r.affiliation?.trim() || UNGROUPED;
                        secondKey = respectType ? (r.type || 'unknown') : '';
                    }
                } else {
                    // When not respecting affiliation, group based on respectType
                    if (respectType) {
                        firstKey = r.type || 'unknown';
                        secondKey = ''; // 不进行二级分组
                    } else {
                        // Neither respecting affiliation nor type, flatten all roles
                        firstKey = 'All Roles';
                        secondKey = '';
                    }
                }
            } else {
                // groupBy === 'none' case handled earlier, this is a fallback
                firstKey = 'unknown';
                secondKey = '';
            }

            if (!affMap.has(firstKey)) { affMap.set(firstKey, new Map()); }
            const tm = affMap.get(firstKey)!;
            if (!tm.has(secondKey)) { tm.set(secondKey, []); }
            tm.get(secondKey)!.push(r);
        }

        const affGroups: RoleHierarchyAffiliationGroup[] = [];
        for (const [firstKey, tMap] of affMap) {
            const typeGroups: RoleHierarchyTypeGroup[] = [];
            for (const [secondKey, arr] of tMap) {
                arr.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' }));
                // Create type groups only if secondKey is not empty
                // Empty means second-level grouping is not needed, handled specifically below
                if (secondKey !== '') {
                    typeGroups.push({ type: secondKey, roles: arr.slice() });
                } else {
                    // For cases without second-level grouping, create a special type group
                    // Using a special marker to denote a "flat" grouping
                    typeGroups.push({ type: '__FLAT__', roles: arr.slice() });
                }
            }
            typeGroups.sort((a, b) => a.type.localeCompare(b.type, 'en', { numeric: true, sensitivity: 'base' }));
            affGroups.push({ affiliation: firstKey, types: typeGroups });
        }

        affGroups.sort((a, b) => a.affiliation.localeCompare(b.affiliation, 'en', { numeric: true, sensitivity: 'base' }));
        return affGroups;
    }

    private buildCustomGroups(
        seen: Set<Role>,
        customGroups: any[],
        respectAffiliation: boolean,
        respectType: boolean
    ): RoleHierarchyAffiliationGroup[] {
        const grouped = new Map<string, Role[]>();
        const ungrouped: Role[] = [];

        // Initialize custom groups
        for (const group of customGroups) {
            if (group.name) {
                grouped.set(group.name, []);
            }
        }

        // Group matching for each role
        for (const role of seen) {
            let matched = false;

            for (const group of customGroups) {
                if (!group.name || !group.patterns || !Array.isArray(group.patterns)) {
                    continue;
                }
                // Custom group matching should use real fields, unaffected by ignore switches;
                // ignore switches only affect whether subsequent display levels are re-grouped by type/affiliation.
                const matchField = group.matchType === 'type'
                    ? (role.type || '')
                    : (role.affiliation || '');

                // Check if matches any pattern
                const isMatch = group.patterns.some((pattern: string) =>
                    matchField.includes(pattern)
                );

                if (isMatch) {
                    grouped.get(group.name)!.push(role);
                    matched = true;
                    break; // Only match the first eligible group
                }
            }

            if (!matched) {
                ungrouped.push(role);
            }
        }

        // If there are ungrouped roles, add to "Other" group
        if (ungrouped.length > 0) {
            grouped.set('Other', ungrouped);
        }

        // If ignoring affiliation and custom groups matching by affiliation exist, flatten at top level:
        // Merge all custom groups into one "All Roles", showing only by type (or flat) as second level.
        const hasAffBased = customGroups.some(g => g?.matchType === 'affiliation');
        if (respectType !== undefined && respectAffiliation === false && hasAffBased) {
            const merged: Role[] = [];
            for (const arr of grouped.values()) { merged.push(...arr); }
            if (ungrouped.length) { merged.push(...ungrouped); }
            if (merged.length === 0) { return []; }
            const typeMap = new Map<string, Role[]>();
            for (const r of merged) {
                const t = respectType ? (r.type || 'unknown') : '__FLAT__';
                if (!typeMap.has(t)) { typeMap.set(t, []); }
                typeMap.get(t)!.push(r);
            }
            const tgs: RoleHierarchyTypeGroup[] = [];
            for (const [t, rs] of typeMap) {
                rs.sort((a,b)=>a.name.localeCompare(b.name,'en',{numeric:true,sensitivity:'base'}));
                tgs.push({ type: t, roles: rs });
            }
            tgs.sort((a,b)=>a.type.localeCompare(b.type,'en',{numeric:true,sensitivity:'base'}));
            return [{ affiliation: 'All Roles', types: tgs }];
        }

        // Build result
        const result: RoleHierarchyAffiliationGroup[] = [];

        for (const [groupName, roles] of grouped) {
            if (roles.length === 0) { continue; }

            // Second level grouping: if type is ignored, flatten (tagged with __FLAT__)
            const typeMap = new Map<string, Role[]>();
            for (const role of roles) {
                const typeKey = respectType ? (role.type || 'unknown') : '__FLAT__';
                if (!typeMap.has(typeKey)) {
                    typeMap.set(typeKey, []);
                }
                typeMap.get(typeKey)!.push(role);
            }

            const typeGroups: RoleHierarchyTypeGroup[] = [];
            for (const [type, typeRoles] of typeMap) {
                typeRoles.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' }));
                typeGroups.push({ type, roles: typeRoles });
            }

            typeGroups.sort((a, b) => a.type.localeCompare(b.type, 'en', { numeric: true, sensitivity: 'base' }));
            result.push({ affiliation: groupName, types: typeGroups });
        }

        // Sort by custom group order, "Other" at the end
        result.sort((a, b) => {
            if (a.affiliation === 'Other') { return 1; }
            if (b.affiliation === 'Other') { return -1; }

            const aIndex = customGroups.findIndex(g => g.name === a.affiliation);
            const bIndex = customGroups.findIndex(g => g.name === b.affiliation);

            return aIndex - bIndex;
        });

        return result;
    }
}

export function getDocumentRolesModel(): DocumentRolesModel {
    return DocumentRolesModel.instance;
}
