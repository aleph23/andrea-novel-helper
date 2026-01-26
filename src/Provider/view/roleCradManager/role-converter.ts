/* eslint-disable curly */
/**
 * Role <-> RoleCardModel Converter
 * Rule Summary:
 * - Save back to backend: extended → custom order flattened into Role (later overwrites earlier for same key), empty values ignored.
 * - Backend specific fields: wordSegmentFilter/packagePath/sourcePath only keep existing, not sent out and not accepting overwrite.
 * - Send to frontend: dynamic keys categorized by extension field whitelist -> extended; rest -> custom.
 * - Basic field synonyms (name/type/description/color/affiliation/aliases/priority/fixes etc.):
 *   If appearing in dynamic keys:
 *     - base not set: backfill base;
 *     - base exists: no longer enter extended/custom, avoids duplicate display.
 */

export type BuiltinType = '主角' | '配角' | '联动角色' | '敏感词' | '词汇' | '正则表达式';
export type RoleType = BuiltinType | string;
export type JsonValue = string | number | boolean | null | string[] | TextStyleOptions | Record<string, any>;

/** Text style configuration */
export interface TextStyleOptions {
    /** Foreground color */
    color?: string;
    /** Background color */
    backgroundColor?: string;
    /** Whether it is bold */
    bold?: boolean;
    /** Whether it is italic */
    italic?: boolean;
    /** Whether it is strikethrough */
    strikethrough?: boolean;
    /** Whether it is underline */
    underline?: boolean;
}

/** ==== Frontend Model ==== */
export interface BaseFieldsCommon {
    name: string;
    type: RoleType;
    uuid?: string; // Role unique identifier (UUID v7)
    /** Foreground color (old field, kept for compatibility) */
    color?: string;
    /** Text style (new field, supports multiple styles) */
    style?: TextStyleOptions;
    priority?: number;
    description?: string;
    affiliation?: string;
    aliases?: string[] | undefined; // Basic field
    fixes?: string[] | undefined;   // Basic field (editable for sensitive words only)
    regex?: string | undefined;     // Regex specific
    regexFlags?: string | undefined;// Regex specific
}

export type ExtendedFields = Record<string, JsonValue>;
export type CustomFields = Record<string, JsonValue>;

export interface RoleCardModel {
    base: BaseFieldsCommon;
    extended?: ExtendedFields;
    custom?: CustomFields;
}

export type RoleCardModelWithId = RoleCardModel & { id?: string };

/** ==== Backend Model (can contain dynamic keys) ==== */
export interface Role {
    name: string;
    type: BuiltinType | string;
    uuid?: string;               // Role unique identifier (UUID v7)
    affiliation?: string;
    aliases?: string[];
    description?: string;
    color?: string;
    /** Text style (new field) */
    style?: TextStyleOptions;
    /** Background color (compatible with old format) */
    backgroundColor?: string;
    /** Whether it is bold (compatible with old format) */
    bold?: boolean;
    /** Whether it is italic (compatible with old format) */
    italic?: boolean;
    /** Whether it is strikethrough (compatible with old format) */
    strikethrough?: boolean;
    /** Whether it is underline (compatible with old format) */
    underline?: boolean;
    wordSegmentFilter?: boolean; // Backend specific (not sent out)
    packagePath?: string;        // Backend specific (not sent out)
    sourcePath?: string;         // Backend specific (not sent out)
    regex?: string;
    regexFlags?: string;
    priority?: number;
    fixes?: string[];            // Compatible with old field fixs -> fixes
}
export type RoleWithId = Role & { id?: string };

// Allow dynamic keys: flattened and inserted (e.g. age/personality/tags etc.)
export type RoleFlat = RoleWithId & Record<string, JsonValue>;

/* ---------------- Constraints and Synonyms Table ---------------- */

// Backend only/basic keys: cannot be overwritten by dynamic keys, and should not appear in extended/custom
const BACKEND_ONLY_KEYS = new Set(['wordSegmentFilter', 'packagePath', 'sourcePath']);
const BASE_KEYS = new Set([
    'id', 'name', 'type', 'uuid', 'description', 'color', 'affiliation', 'aliases',
    'regex', 'regexFlags', 'priority', 'fixes', 'fixs',
    'style', 'backgroundColor', 'bold', 'italic', 'strikethrough', 'underline', // Style fields
    ...BACKEND_ONLY_KEYS,
]);

// Basic field synonyms (used for "backfill base from dynamic keys" and "avoid duplicate when sending to frontend")
const BASE_SYNONYMS: Record<string, keyof BaseFieldsCommon | 'priority' | 'fixes' | 'style'> = {
    // name
    'name': 'name', '名称': 'name', '名字': 'name',
    // type
    'type': 'type', '类型': 'type',
    // description
    'description': 'description', '描述': 'description',
    // color
    'color': 'color', '颜色': 'color',
    // affiliation
    'affiliation': 'affiliation', '从属': 'affiliation',
    // aliases
    'alias': 'aliases', 'aliases': 'aliases', '别名': 'aliases',
    // priority (though it's a basic field, treated as synonym here for backfilling)
    'priority': 'priority', '优先级': 'priority',
    // fixes (sensitive words only)
    'fixes': 'fixes', 'fixs': 'fixes',
    // style (text style)
    'style': 'style', '样式': 'style',
};

// Extension field whitelist (Eng/Chn, singular/plural, Chinese synonyms)
const EXTENDED_WHITELIST = new Set([
    // Those already in base are also added to whitelist for categorization (actually won't enter extended)
    'name', '描述', 'description', 'type', '类型', 'color', '颜色', 'affiliation', '从属', 'alias', 'aliases', '别名',

    // Agreed extension fields
    'age', '年龄',
    'gender', '性别',
    'occupation', '职业',
    'personality', '性格',
    'appearance', '外貌',
    'background', '背景',
    'relationship', 'relationships', '关系',
    'skill', 'skills', '技能',
    'weakness', 'weaknesses', '弱点',
    'goal', 'goals', '目标',
    'motivation', '动机',
    'fear', 'fears', '恐惧',
    'secret', 'secrets', '秘密',
    'quote', 'quotes', '台词',
    'note', 'notes', '备注',
    'tag', 'tags', '标签',
    'category', '分类',
    'level', '等级',
    'status', '状态',
    'location', '位置',
    'origin', '出身',
    'family', '家庭',
    'education', '教育',
    'hobby', 'hobbies', '爱好',
]);

const norm = (k: string) => k.trim().toLowerCase();

/* ---------------- Utilities ---------------- */

function isEmptyish(v: unknown): boolean {
    if (v === undefined || v === null) {return true;}
    if (typeof v === 'string') {return v.trim().length === 0;}
    if (typeof v === 'number') {return Number.isNaN(v);}
    if (Array.isArray(v)) {return v.length === 0 || v.every(isEmptyish);}
    if (typeof v === 'object') {
        const entries = Object.entries(v as Record<string, unknown>);
        return entries.length === 0 || entries.every(([, vv]) => isEmptyish(vv));
    }
    return false;
}

function toStringArray(v: unknown): string[] | undefined {
    if (isEmptyish(v)) {return undefined;}
    if (Array.isArray(v)) {
        const arr = v.map(x => String(x).trim()).filter(s => s.length > 0);
        return arr.length ? arr : undefined;
    }
    const s = String(v).trim();
    return s ? [s] : undefined;
}

// Converge to JsonValue; arrays are always string[]
function toJsonValue(v: unknown): JsonValue {
    if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        return v as JsonValue;
    }
    if (Array.isArray(v)) {
        const arr = v.map(x => String(x ?? '').trim()).filter(Boolean);
        return arr as JsonValue;
    }
    // Object/Function etc. fallback: stringify
    try {
        return JSON.stringify(v);
    } catch {
        return String(v);
    }
}

/* ---------------- Send to Frontend: RoleFlat -> RoleCardModelWithId ---------------- */

export function roleToRoleCardModel(role: RoleFlat): RoleCardModelWithId {
    const base: BaseFieldsCommon = {
        name: role.name,
        type: role.type,
        uuid: role.uuid,
        color: role.color,
        priority: role.priority,
        description: role.description,
        affiliation: role.affiliation,
        aliases: role.aliases ? [...role.aliases] : undefined,
        fixes: role.fixes ? [...role.fixes] : undefined,
        regex: role.regex,
        regexFlags: role.regexFlags,
    };

    // Handle style field (prioritize style object, otherwise build from individual fields)
    const styleObj: TextStyleOptions = {};
    if (role.style && typeof role.style === 'object') {
        Object.assign(styleObj, role.style);
    } else {
        // Compatibility with old format: build style from individual fields
        if (role.color) styleObj.color = role.color;
        if (role.backgroundColor) styleObj.backgroundColor = role.backgroundColor;
        if (role.bold) styleObj.bold = true;
        if (role.italic) styleObj.italic = true;
        if (role.strikethrough) styleObj.strikethrough = true;
        if (role.underline) styleObj.underline = true;
    }
    if (Object.keys(styleObj).length > 0) {
        base.style = styleObj;
    }

    const extended: ExtendedFields = {};
    const custom: CustomFields = {};

    for (const [k, rawV] of Object.entries(role)) {
        if (BASE_KEYS.has(k)) {continue;} // Skip basic/backend only
        const nk = norm(k);
        const v = toJsonValue(rawV);
        if (isEmptyish(v)) {continue;}

        // If it's a "basic field synonym", and base not set -> backfill base; otherwise ignore (avoid duplicate)
        const baseKey = BASE_SYNONYMS[nk as keyof typeof BASE_SYNONYMS];
        if (baseKey) {
            if (baseKey === 'aliases') {
                if (!base.aliases) {base.aliases = toStringArray(v) ?? base.aliases;}
            } else if (baseKey === 'priority') {
                if (typeof base.priority !== 'number') {
                    const n = Array.isArray(v) ? Number(v[0]) : Number(v as any);
                    if (!Number.isNaN(n)) {base.priority = n;}
                }
            } else if (baseKey === 'style') {
                // style is special field, needs JSON parsing
                if (!base.style) {
                    try {
                        base.style = typeof v === 'string' ? JSON.parse(v) : v;
                    } catch { /* ignore */ }
                }
            } else if (!base[baseKey as keyof BaseFieldsCommon]) {
                base[baseKey] = Array.isArray(v) ? (v[0] as any) : (v as any);
            }
            continue;
        }

        // Categorize: hit extension whitelist -> extended; else -> custom
        if (EXTENDED_WHITELIST.has(nk)) {extended[k] = v;}
        else {custom[k] = v;}
    }

    return {
        id: role.id,
        base,
        extended: Object.keys(extended).length ? extended : undefined,
        custom: Object.keys(custom).length ? custom : undefined,
    };
}

/* ---------------- Return to Backend: RoleCardModelWithId -> RoleFlat ---------------- */

export function roleCardModelToRoleFlat(model: RoleCardModelWithId, existing?: RoleFlat): RoleFlat {
    const base = model.base;

    // Start from existing, keep backend specific
    const out: RoleFlat = {
        ...(existing ?? ({} as RoleFlat)),
        ...(model.id ?? existing?.id ? { id: model.id ?? existing?.id } : {}),
        name: !isEmptyish(base.name) ? base.name : (existing?.name ?? ''),
        type: !isEmptyish(base.type) ? base.type : (existing?.type ?? '词汇'),
    };

    const setIf = <K extends keyof RoleFlat>(key: K, val: unknown) => {
        if (!isEmptyish(val)) {(out as any)[key] = val;}
    };
    setIf('uuid', base.uuid);
    setIf('affiliation', base.affiliation);
    setIf('aliases', toStringArray(base.aliases));
    setIf('description', base.description);

    // color field handling: if style.color exists, do not save color separately (avoid duplicate)
    const hasStyleColor = base.style && typeof base.style === 'object' && (base.style as TextStyleOptions).color;
    if (!hasStyleColor) {
        setIf('color', base.color);
    }

    setIf('regex', base.regex);
    setIf('regexFlags', base.regexFlags);
    if (typeof base.priority === 'number' && !Number.isNaN(base.priority)) {out.priority = base.priority;}
    setIf('fixes', toStringArray(base.fixes));

    // Handle style field: only save style object, do not flatten to individual fields
    if (base.style && typeof base.style === 'object') {
        const style = base.style as TextStyleOptions;
        // Only save when style object contains actual content
        if (style.color || style.backgroundColor || style.bold || style.italic || style.strikethrough || style.underline) {
            setIf('style', style);
        }
    }

    // Backend specific only keeps existing (ignores frontend)
    if (existing) {
        out.wordSegmentFilter = existing.wordSegmentFilter;
        out.packagePath = existing.packagePath;
        out.sourcePath = existing.sourcePath;
    } else {
        delete out.wordSegmentFilter;
        delete out.packagePath;
        delete out.sourcePath;
    }

    // Flatten: extended -> custom (custom overwrites extended)
    const flatten = (bag?: Record<string, unknown>) => {
        if (!bag || typeof bag !== 'object') {return;}
        for (const [k, val] of Object.entries(bag)) {
            const nk = norm(k);
            // Prohibit overwriting basic/backend fields or their synonyms with dynamic keys
            if (BASE_KEYS.has(k) || BASE_SYNONYMS[nk as keyof typeof BASE_SYNONYMS]) {continue;}

            const v = toJsonValue(val);
            if (isEmptyish(v)) {continue;} // Empty value ignored
            out[k] = v;                  // Dynamic keys merged directly into Role
        }
    };
    flatten(model.extended); // extended writes first
    flatten(model.custom);   // custom overwrites extended

    return out;
}

/* ---------------- Batch API ---------------- */

export function rolesToCardModels(list: RoleFlat[]): RoleCardModelWithId[] {
    return list.map(roleToRoleCardModel);
}

export function cardModelsToRoles(
    list: RoleCardModelWithId[],
    existingById?: Map<string, RoleFlat>,
): RoleFlat[] {
    return list.map(m => {
        const keep = m.id && existingById ? existingById.get(m.id) : undefined;
        return roleCardModelToRoleFlat(m, keep);
    });
}
