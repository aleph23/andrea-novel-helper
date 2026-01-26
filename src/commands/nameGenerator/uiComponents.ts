import * as vscode from 'vscode';
import { nameGeneratorService } from '../../services/nameGeneratorService';
import { NameGenerationOptions, GeneratedName } from '../../types/names';

/**
 * Get native language name mapping
 */
export function getNativeNames(): Record<string, string> {
	return {
		'zh_CN': '简体中文',
		'zh_TW': '繁體中文',
		'en_US': 'English (US)',
		'en_GB': 'English (UK)',
		'en_AU': 'English (Australia)',
		'en_CA': 'English (Canada)',
		'en_IE': 'English (Ireland)',
		'en_IN': 'English (India)',
		'en_NG': 'English (Nigeria)',
		'en_ZA': 'English (South Africa)',
		'fr': 'Français',
		'fr_CA': 'Français (Canada)',
		'fr_BE': 'Français (Belgique)',
		'fr_CH': 'Français (Suisse)',
		'de': 'Deutsch',
		'de_AT': 'Deutsch (Österreich)',
		'de_CH': 'Deutsch (Schweiz)',
		'es': 'Español',
		'es_MX': 'Español (México)',
		'it': 'Italiano',
		'pt_BR': 'Português (Brasil)',
		'pt_PT': 'Português (Portugal)',
		'ru': 'Русский',
		'ja': '日本語',
		'ko': '한국어',
		'th': 'ไทย',
		'vi': 'Tiếng Việt',
		'ar': 'العربية',
		'fa': 'فارسی',
		'ur': 'اردو',
		'hi': 'हिन्दी',
		'pl': 'Polski',
		'cs_CZ': 'Čeština',
		'hu': 'Magyar',
		'hr': 'Hrvatski',
		'ro': 'Română',
		'sk': 'Slovenčina',
		'uk': 'Українська',
		'sv': 'Svenska',
		'nb_NO': 'Norsk',
		'da': 'Dansk',
		'fi': 'Suomi',
		'is': 'Íslenska',
		'nl': 'Nederlands',
		'el': 'Ελληνικά',
		'tr': 'Türkçe',
		'he': 'עברית',
		'fantasy': 'Fantasy'
	};
}

/**
 * Show culture selection interface
 */
export async function showCultureSelection(title?: string): Promise<{label: string, culture: string} | undefined> {
	const cultures = nameGeneratorService.getSupportedCultures();
	const nativeNames = getNativeNames();

	// Determine display format according to current UI language
	const cultureOptions = cultures.map(c => {
		const nativeName = nativeNames[c.code] || c.code;
		const localizedName = c.displayName; // Already localized name based on UI language
		const label = `${nativeName} (${c.code}) [${localizedName}]`;

		return {
			label,
			culture: c.code
		};
	});

	const selectedCulture = await vscode.window.showQuickPick(cultureOptions, {
		placeHolder: 'Select character culture background',
		title: title || 'Select Culture Background'
	});

	return selectedCulture;
}

/**
 * Show a separate culture selection interface (for surname or first name)
 */
export async function showSeparateCultureSelection(partName: string, title?: string): Promise<{label: string, culture: string} | undefined> {
	const cultures = nameGeneratorService.getSupportedCultures();
	const nativeNames = getNativeNames();

	// Determine display format according to current UI language
	const cultureOptions = cultures.map(c => {
		const nativeName = nativeNames[c.code] || c.code;
		const localizedName = c.displayName; // Already localized name based on UI language
		const label = `${nativeName} (${c.code}) [${localizedName}]`;

		return {
			label,
			culture: c.code
		};
	});

	const selectedCulture = await vscode.window.showQuickPick(cultureOptions, {
		placeHolder: `Select culture background for ${partName}`,
		title: title || `Select ${partName} Culture Background`
	});

	return selectedCulture;
}

/**
 * Show gender selection interface
 */
export async function showGenderSelection(title?: string): Promise<{label: string, value: 'male' | 'female' | 'neutral' | 'any'} | undefined> {
	const genderOptions = [
		{ label: 'Male', value: 'male' as const },
		{ label: 'Female', value: 'female' as const },
		{ label: 'Neutral', value: 'neutral' as const },
		{ label: 'Random', value: 'any' as const }
	];

	const selectedGender = await vscode.window.showQuickPick(genderOptions, {
		placeHolder: 'Select character gender',
		title: title || 'Select Gender'
	});

	return selectedGender;
}

/**
 * Show style selection interface
 */
export async function showStyleSelection(culture: string, title?: string): Promise<{label: string, value: string} | undefined> {
	const availableStyles = nameGeneratorService.getAvailableStyles(culture);
	const styleOptions = availableStyles.map(style => ({
		label: getStyleDisplayName(style),
		value: style
	}));

	const selectedStyle = await vscode.window.showQuickPick(styleOptions, {
		placeHolder: 'Select name style',
		title: title || 'Select Style'
	});

	return selectedStyle;
}

/**
 * Get display name for style
 */
export function getStyleDisplayName(style: string): string {
	const styleNames: Record<string, string> = {
		'modern': 'Modern',
		'classic': 'Classic',
		'fantasy': 'Fantasy',
		'sci-fi': 'Sci-Fi',
		'historical': 'Historical',
		'high-fantasy': 'High Fantasy',
		'dark-fantasy': 'Dark Fantasy',
		'romance': 'Romance'
	};

	return styleNames[style] || style;
}

/**
 * Show generation order selection interface
 */
export async function showGenerationOrderSelection(title?: string): Promise<{ label: string, value: string } | undefined> {
	const orderOptions = [
		{ label: 'Random surname first, then random first name', value: 'surname-first' },
		{ label: 'Random first name first, then random surname', value: 'firstname-first' },
		{ label: 'Enter custom surname, then random first name', value: 'custom-surname' },
		{ label: 'Enter custom first name, then random surname', value: 'custom-firstname' }
	];

	const selectedOrder = await vscode.window.showQuickPick(orderOptions, {
		placeHolder: 'Select name generation order',
		title: title || 'Select Generation Order'
	});

	return selectedOrder;
}

/**
 * Show mixed culture selection interface
 */
export async function showMixedCultureSelection(title?: string): Promise<boolean | undefined> {
	const mixedOptions = [
		{ label: 'Use the same culture background', value: false },
		{ label: 'Select different culture backgrounds for surname and first name (composite names)', value: true }
	];

	const selectedOption = await vscode.window.showQuickPick(mixedOptions, {
		placeHolder: 'Select culture background setting',
		title: title || 'Culture Background Settings'
	});

	return selectedOption?.value;
}

/**
 * Show translation option selection interface
 */
export async function showTranslationSelection(title?: string): Promise<{ label: string, value: boolean } | undefined> {
	const translationOptions = [
		{ label: 'Yes, generate localized translation aliases', value: true },
		{ label: 'No, only use original names', value: false }
	];

	const selectedOption = await vscode.window.showQuickPick(translationOptions, {
		placeHolder: 'Add localized translation aliases for generated names?',
		title: title || 'Select Translation Option'
	});

	return selectedOption;
}

/**
 * Show romanization selection interface
 */
export async function showRomanizationSelection(title?: string): Promise<{ label: string, value: boolean } | undefined> {
	const romanizationOptions = [
		{ label: 'Yes, generate romanized aliases', value: true },
		{ label: 'No, skip romanization', value: false }
	];

	const selectedOption = await vscode.window.showQuickPick(romanizationOptions, {
		placeHolder: 'Generate romanization for non-latin names? (e.g. Pinyin for Chinese names)',
		title: title || 'Romanization Options'
	});

	return selectedOption;
}

/**
 * Show target language selection interface
 */
export async function showTargetLanguageSelection(title?: string): Promise<string | undefined> {
	const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper');
	const targets = cfg.get<string[]>('translate.targets', ['Chinese', 'English', 'Japanese', 'German', 'French', 'Korean', 'Traditional Chinese', 'Latin', 'Greek']);

	const selectedTarget = await vscode.window.showQuickPick(targets, {
		placeHolder: 'Select target language for translation',
		title: title || 'Select Target Language'
	});

	return selectedTarget;
}

/**
 * Show custom surname input interface
 */
export async function showCustomSurnameInput(options: NameGenerationOptions, title?: string): Promise<GeneratedName | undefined> {
	const customSurname = await vscode.window.showInputBox({
		placeHolder: 'Enter custom surname',
		prompt: 'Please enter surname',
		title: title || 'Enter Custom Surname',
		validateInput: (value) => {
			if (!value.trim()) {
				return 'Surname cannot be empty';
			}
			if (value.trim().length > 10) {
				return 'Surname length cannot exceed 10 characters';
			}
			return null;
		}
	});

	if (!customSurname) return undefined;

	return {
		fullName: customSurname.trim(),
		firstName: '',
		lastName: customSurname.trim(),
		culture: options.culture || 'zh_CN',
		gender: (options.gender === 'any' ? 'neutral' : (options.gender || 'neutral')) as 'male' | 'female' | 'neutral',
		style: options.style || 'modern',
		origin: 'User input'
	};
}

/**
 * Show custom first name input interface
 */
export async function showCustomFirstNameInput(options: NameGenerationOptions, title?: string): Promise<GeneratedName | undefined> {
	const customFirstName = await vscode.window.showInputBox({
		placeHolder: 'Enter custom first name',
		prompt: 'Please enter first name',
		title: title || 'Enter Custom First Name',
		validateInput: (value) => {
			if (!value.trim()) {
				return 'First name cannot be empty';
			}
			if (value.trim().length > 20) {
				return 'First name length cannot exceed 20 characters';
			}
			return null;
		}
	});

	if (!customFirstName) return undefined;

	return {
		fullName: customFirstName.trim(),
		firstName: customFirstName.trim(),
		lastName: '',
		culture: options.culture || 'zh_CN',
		gender: (options.gender === 'any' ? 'neutral' : (options.gender || 'neutral')) as 'male' | 'female' | 'neutral',
		style: options.style || 'modern',
		origin: 'User input'
	};
}

/**
 * Show count input interface
 */
export async function showCountInput(title?: string, defaultValue: string = '5'): Promise<number | undefined> {
	const countInput = await vscode.window.showInputBox({
		prompt: 'Enter generation count',
		value: defaultValue,
		title: title || 'Enter Generation Count',
		validateInput: (value) => {
			const num = parseInt(value);
			if (isNaN(num) || num < 1 || num > 50) {
				return 'Please enter a number between 1 and 50';
			}
			return null;
		}
	});

	if (!countInput) return undefined;
	return parseInt(countInput);
}

/**
 * Show whether to include surname choice interface
 */
export async function showIncludeSurnameSelection(title?: string): Promise<boolean | undefined> {
	const surnameOptions = [
		{ label: 'Include surname', value: true },
		{ label: 'First name only', value: false }
	];

	const selectedOption = await vscode.window.showQuickPick(surnameOptions, {
		placeHolder: 'Include surname?',
		title: title || 'Include Surname'
	});

	return selectedOption?.value;
}
