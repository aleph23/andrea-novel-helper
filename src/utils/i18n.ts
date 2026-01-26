import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';

// Cache loaded language files
let languageCache: Map<string, Record<string, string>> = new Map();
let extensionPath: string = '';

// Initialization function, called when the extension is activated
export function initI18n(extPath: string) {
  extensionPath = extPath;
  loadLanguageFiles();
}

// Load all language files
function loadLanguageFiles() {
  if (!extensionPath) { return; }

  const l10nDir = path.join(extensionPath, 'l10n');
  if (!fs.existsSync(l10nDir)) { return; }

  try {
    const files = fs.readdirSync(l10nDir);
    for (const file of files) {
      if ((file.startsWith('bundle.l10n') || file.startsWith('anhName.l10n')) && file.endsWith('.json')) {
        const filePath = path.join(l10nDir, file);
        try {
          const content = fs.readFileSync(filePath, 'utf8');
          const translations = JSON.parse(content);

          // Extract language code from filename
          let langCode = 'en'; // Default English
          if (file === 'bundle.l10n.zh-cn.json' || file === 'anhName.l10n.zh-cn.json') {
            langCode = 'zh-cn';
          } else if (file === 'bundle.l10n.zh-tw.json' || file === 'anhName.l10n.zh-tw.json') {
            langCode = 'zh-tw';
          } else if (file === 'bundle.l10n.ja.json' || file === 'anhName.l10n.ja.json') {
            langCode = 'ja';
          } else if (file.includes('.')) {
            // bundle.l10n.{lang}.json or anhName.l10n.{lang}.json format
            const parts = file.split('.');
            if (parts.length >= 3) {
              langCode = parts[2];
            }
          }

          // Merge translations, anhName translations will overwrite bundle translations (if keys are the same)
          if (!languageCache.has(langCode)) {
            languageCache.set(langCode, {});
          }
          const existing = languageCache.get(langCode)!;
          languageCache.set(langCode, { ...existing, ...translations });
        } catch (err) {
          console.warn('[i18n] Failed to load', file, ':', err);
        }
      }
    }
  } catch (err) {
    console.warn('[i18n] Failed to read l10n directory:', err);
  }
}

// Get translation, prioritizing vscode.l10n, falling back to manually loaded files
export function getTranslation(key: string, fallback: string): string {
  // First try VS Code's l10n
  try {
    const vscodeTranslation = vscode.l10n.t(key);
    // If vscode.l10n.t returns something other than the original key, a translation was found
    if (vscodeTranslation !== key) {
      return vscodeTranslation;
    }
  } catch (err) {
    // vscode.l10n.t might fail, continue using fallback
  }

  // fallback to manually loaded language files
  const locale = vscode.env.language || 'en';

  // Try exact match
  let translations = languageCache.get(locale);
  if (translations && translations[key]) {
    return translations[key];
  }

  // Try language main code match (zh-cn -> zh)
  const mainLang = locale.split('-')[0];
  if (mainLang !== locale) {
    translations = languageCache.get(mainLang);
    if (translations && translations[key]) {
      return translations[key];
    }
  }

  // Try similar languages (zh -> zh-cn)
  for (const [lang, trans] of languageCache) {
    if (lang.startsWith(mainLang) && trans[key]) {
      return trans[key];
    }
  }

  // Fallback to English
  translations = languageCache.get('en');
  if (translations && translations[key]) {
    return translations[key];
  }

  return fallback;
}

function humanize(s: string): string {
  if (!s) { return s; }
  // turn snake/camel to Title Case roughly
  const norm = s.replace(/[_\-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2');
  return norm.charAt(0).toUpperCase() + norm.slice(1);
}

export function labelForRoleKey(rawKey: string): string {
  if (!rawKey) { return rawKey; }

  // If input is already an l10n id (role.key.*), search for translation directly
  if (rawKey.startsWith('role.key.')) {
    const suf = rawKey.slice('role.key.'.length);
    return getTranslation(rawKey, humanize(suf));
  }

  // For custom or non-standard keys, first check for direct translation
  const directTranslation = getTranslation(rawKey, '');
  if (directTranslation) {
    return directTranslation;
  }

  // Try building key in role.key.* format
  const standardId = `role.key.${rawKey}`;
  const standardTranslation = getTranslation(standardId, '');
  if (standardTranslation) {
    return standardTranslation;
  }

  // If none found, return humanized original key name
  return humanize(rawKey);
}
