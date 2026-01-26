/** ====== Type Declarations (Consistent with Constraints) ====== */
export type BuiltinType = '主角' | '配角' | '联动角色' | '敏感词' | '词汇' | '正则表达式';
export type RoleType = BuiltinType | string;
export type JsonValue = string | number | boolean | null | string[];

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
  aliases?: string[] | undefined; // Independent: basic field
  fixes?: string[] | undefined; // Independent: basic field (editable for sensitive words only)
  regex?: string | undefined; // Regex specific: basic field
  regexFlags?: string | undefined; // Regex specific: basic field
}

export type ExtendedFields = Record<string, JsonValue>;
export type CustomFields = Record<string, JsonValue>;
export interface RoleCardModel {
  base: BaseFieldsCommon;
  extended?: ExtendedFields | undefined;
  custom?: CustomFields | undefined;
}
