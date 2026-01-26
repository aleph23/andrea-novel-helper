import * as vscode from 'vscode';
import { nameGeneratorService } from '../services/nameGeneratorService';
import { NameGenerationOptions } from '../types/names';
import { generateRandomCharacterWorkflow, generateStepByStepCharacterWorkflow } from './nameGenerator/characterWorkflow';
import { showCountInput, showIncludeSurnameSelection } from './nameGenerator/uiComponents';
import { showNameSelection } from './nameGenerator/selectionComponents';
import { showStatsDialog } from './nameGenerator/statsDialog';

/**
 * Register name generation related commands
 */
export function registerNameGeneratorCommands(context: vscode.ExtensionContext): void {

	// Generate random names command
	const generateNamesCommand = vscode.commands.registerCommand('andrea-novel-helper.generateRandomNames', async () => {
		await showNameGenerationDialog();
	});

	// Quick generate names command (using default settings)
	const quickGenerateCommand = vscode.commands.registerCommand('andrea-novel-helper.quickGenerateName', async () => {
		try {
			const names = await nameGeneratorService.generateNames({ count: 5 });
			await showNameSelection(names);
		} catch (error) {
			vscode.window.showErrorMessage(`Failed to generate names: ${error}`);
		}
	});

	// Show name generation statistics command
	const showStatsCommand = vscode.commands.registerCommand('andrea-novel-helper.showNameGeneratorStats', async () => {
		const stats = nameGeneratorService.getStats();
		await showStatsDialog(stats);
	});

	// Randomly generate character command
	const generateCharacterCommand = vscode.commands.registerCommand('andrea-novel-helper.generateRandomCharacter', async () => {
		await generateRandomCharacterWorkflow();
	});

	// Step-by-step random character generation command - Added
	const generateStepByStepCharacterCommand = vscode.commands.registerCommand('andrea-novel-helper.generateStepByStepCharacter', async () => {
		await generateStepByStepCharacterWorkflow();
	});

	context.subscriptions.push(generateNamesCommand, quickGenerateCommand, showStatsCommand, generateCharacterCommand, generateStepByStepCharacterCommand);
}

/**
 * Show name generation dialog
 */
async function showNameGenerationDialog(): Promise<void> {
	// Get supported culture list
	const cultures = nameGeneratorService.getSupportedCultures();

	// Get native name for languages (language's own expression)
	const getNativeNameForRegular = (cultureCode: string): string => {
		const nativeNames: { [key: string]: string } = {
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
		return nativeNames[cultureCode] || cultureCode;
	};

	// Decide display format based on current UI language
	const cultureOptions = cultures.map(c => {
		const nativeName = getNativeNameForRegular(c.code);
		const localizedName = c.displayName; // Already localized based on the current UI language
		const label = `${nativeName} (${c.code}) [${localizedName}]`;

		return {
			label,
			description: c.code,
			culture: c.code
		};
	});

	// Culture selection
	const selectedCulture = await vscode.window.showQuickPick(cultureOptions, {
		placeHolder: 'Select cultural background',
		canPickMany: false
	});

	if (!selectedCulture) {
		return;
	}

	// Gender selection
	const genderOptions = [
		{ label: 'Male', value: 'male' as const },
		{ label: 'Female', value: 'female' as const },
		{ label: 'Neutral', value: 'neutral' as const },
		{ label: 'Any', value: 'any' as const }
	];

	const selectedGender = await vscode.window.showQuickPick(genderOptions, {
		placeHolder: 'Select gender',
		canPickMany: false
	});

	if (!selectedGender) {
		return;
	}

	// Style selection
	const availableStyles = nameGeneratorService.getAvailableStyles(selectedCulture.culture);
	const styleOptions = availableStyles.map(style => ({
		label: getStyleDisplayName(style),
		value: style
	}));

	const selectedStyle = await vscode.window.showQuickPick(styleOptions, {
		placeHolder: 'Select style',
		canPickMany: false
	});

	if (!selectedStyle) {
		return;
	}

	// Quantity input
	const count = await showCountInput();
	if (!count) {
		return;
	}

	// Whether to include surname
	const includeSurname = await showIncludeSurnameSelection();
	if (includeSurname === undefined) {
		return;
	}

	// Generate names
	try {
		await vscode.window.withProgress({
			location: vscode.ProgressLocation.Notification,
			title: 'Generating names...',
			cancellable: false
		}, async (progress) => {
			progress.report({ increment: 0 });

			const options: NameGenerationOptions = {
				culture: selectedCulture.culture,
				gender: selectedGender.value,
				style: selectedStyle.value,
				count: count,
				includeSurname: includeSurname
			};

			const names = await nameGeneratorService.generateNames(options);

			progress.report({ increment: 100 });

			// Show generated names
			await showNameSelection(names);
		});
	} catch (error) {
		vscode.window.showErrorMessage(`Failed to generate names: ${error}`);
	}
}

/**
 * Get display name for style
 */
function getStyleDisplayName(style: string): string {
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
