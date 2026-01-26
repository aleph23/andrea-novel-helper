/* eslint-disable curly */
import * as vscode from 'vscode';
import * as path from 'path';
import { nameGeneratorService } from '../../services/nameGeneratorService';
import { NameGenerationOptions, GeneratedName } from '../../types/names';
import { translateTextWithLLM, generateRomanizedName, mapMixedCultureNameWithLLM } from './translationUtils';
import { showTranslationStatus, hideTranslationStatus } from '../../typo/typoService';
import {
	showCultureSelection,
	showGenderSelection,
	showStyleSelection,
	showGenerationOrderSelection,
	showMixedCultureSelection,
	showSeparateCultureSelection,
	showCustomSurnameInput,
	showCustomFirstNameInput,
	showTranslationSelection,
	showTargetLanguageSelection,
	showRomanizationSelection
} from './uiComponents';
import { showSurnameSelection, showFirstNameSelection, showCharacterNameSelection, showFinalNameConfirmation } from './selectionComponents';
import { selectOrCreateFile } from '../addRoleFileSelector';
import { generateRoleNameHash } from '../../utils/uuidUtils';
import { addRoleToFile } from '../../utils/roleFileHandler';
import { loadRoles } from '../../activate';
import { updateDecorations } from '../../events/updateDecorations';

/**
 * Complete workflow for randomly generating a character
 */
export async function generateRandomCharacterWorkflow(): Promise<void> {
	try {
		// Step 1: Select culture style
		const cultureSelection = await showCultureSelection('Random Character Generation - Step 1/5: Select Culture Background');
		if (!cultureSelection) return;

		// Step 2: Select gender
		const genderSelection = await showGenderSelection('Random Character Generation - Step 2/5: Select Gender');
		if (!genderSelection) return;

		// Step 3: Select name style
		const styleSelection = await showStyleSelection(cultureSelection.culture, 'Random Character Generation - Step 3/5: Select Style');
		if (!styleSelection) return;

		// Step 4: Generate name list
		const generationOptions = {
			culture: cultureSelection.culture,
			gender: genderSelection.value,
			style: styleSelection.value,
			count: 10
		};
		const names = await generateCharacterNames(generationOptions);

		// Step 5: Show name selection interface
		const selectedName = await showCharacterNameSelection(names, generationOptions);
		if (!selectedName) return;

		// Step 6: Generate romanization for non-latin cultural backgrounds
		const needsRomanization = ['zh_CN', 'zh_TW', 'ja', 'ko', 'th', 'vi', 'ar', 'fa', 'ur', 'hi', 'ru', 'he', 'uk'];
		if (needsRomanization.includes(generationOptions.culture)) {
			const wantRomanization = await showRomanizationSelection('Random Character Generation - Romanization Options');

			if (wantRomanization?.value) {
				try {
					showTranslationStatus('Generating romanization');
					const romanizedName = await generateRomanizedName(selectedName.fullName, generationOptions.culture);
					hideTranslationStatus();

					// Add romanization to selectedName
					if (romanizedName && romanizedName.trim()) {
						selectedName.romanizedName = romanizedName.trim();
					}
				} catch (error) {
					hideTranslationStatus();
					vscode.window.showErrorMessage(`Romanization failed: ${error}`);
					// Continue execution on failure, don't interrupt the whole process
				}
			}
		}

		// Step 7: Create character file
		await createCharacterName(selectedName, generationOptions);

	} catch (error) {
		vscode.window.showErrorMessage(`Character generation failed: ${error}`);
	}
}

/**
 * Complete workflow for step-by-step character generation
 */
export async function generateStepByStepCharacterWorkflow(): Promise<void> {
	try {
		// Step 1: Select culture style
		const cultureSelection = await showCultureSelection('Step-by-step Character Generation - Step 1/8: Select Culture Background');
		if (!cultureSelection) return;

		// Step 2: Select gender
		const genderSelection = await showGenderSelection('Step-by-step Character Generation - Step 2/8: Select Gender');
		if (!genderSelection) return;

		// Step 3: Select name style
		const styleSelection = await showStyleSelection(cultureSelection.culture, 'Step-by-step Character Generation - Step 3/8: Select Style');
		if (!styleSelection) return;

		const generationOptions = {
			culture: cultureSelection.culture,
			gender: genderSelection.value,
			style: styleSelection.value
		};

		// Step 4: Select generation order
		const orderSelection = await showGenerationOrderSelection('Step-by-step Character Generation - Step 4/8: Select Generation Order');
		if (!orderSelection) return;

		// Step 4.5: Select whether to use different culture backgrounds
		const useMixedCultures = await showMixedCultureSelection('Step-by-step Character Generation - Step 4.5/8: Culture Background Settings');
		if (useMixedCultures === undefined) return;

		let selectedSurname: GeneratedName | undefined;
		let selectedFirstName: GeneratedName | undefined;
		let firstNameCulture = generationOptions.culture;
		let surnameCulture = generationOptions.culture;

		if (orderSelection.value === 'surname-first') {
			// Generate surname first, then first name
			if (useMixedCultures) {
				// Select culture background for surname
				const surnameCultureSelection = await showSeparateCultureSelection('Surname', 'Step-by-step Character Generation - Select Surname Culture Background');
				if (!surnameCultureSelection) return;
				surnameCulture = surnameCultureSelection.culture;

				selectedSurname = await showSurnameSelection({ ...generationOptions, culture: surnameCulture }, 'Step-by-step Character Generation - Select Surname');
				if (!selectedSurname) return;

				// Select culture background for first name
				const firstNameCultureSelection = await showSeparateCultureSelection('First Name', 'Step-by-step Character Generation - Select First Name Culture Background');
				if (!firstNameCultureSelection) return;
				firstNameCulture = firstNameCultureSelection.culture;

				selectedFirstName = await showFirstNameSelection({ ...generationOptions, culture: firstNameCulture }, 'Step-by-step Character Generation - Select First Name');
				if (!selectedFirstName) return;
			} else {
				selectedSurname = await showSurnameSelection(generationOptions, 'Step-by-step Character Generation - Select Surname');
				if (!selectedSurname) return;

				selectedFirstName = await showFirstNameSelection(generationOptions, 'Step-by-step Character Generation - Select First Name');
				if (!selectedFirstName) return;
			}
		} else if (orderSelection.value === 'firstname-first') {
			// Generate first name first, then surname
			if (useMixedCultures) {
				// Select culture background for first name
				const firstNameCultureSelection = await showSeparateCultureSelection('First Name', 'Step-by-step Character Generation - Select First Name Culture Background');
				if (!firstNameCultureSelection) return;
				firstNameCulture = firstNameCultureSelection.culture;

				selectedFirstName = await showFirstNameSelection({ ...generationOptions, culture: firstNameCulture }, 'Step-by-step Character Generation - Select First Name');
				if (!selectedFirstName) return;

				// Select culture background for surname
				const surnameCultureSelection = await showSeparateCultureSelection('Surname', 'Step-by-step Character Generation - Select Surname Culture Background');
				if (!surnameCultureSelection) return;
				surnameCulture = surnameCultureSelection.culture;

				selectedSurname = await showSurnameSelection({ ...generationOptions, culture: surnameCulture }, 'Step-by-step Character Generation - Select Surname');
				if (!selectedSurname) return;
			} else {
				selectedFirstName = await showFirstNameSelection(generationOptions, 'Step-by-step Character Generation - Select First Name');
				if (!selectedFirstName) return;

				selectedSurname = await showSurnameSelection(generationOptions, 'Step-by-step Character Generation - Select Surname');
				if (!selectedSurname) return;
			}
		} else if (orderSelection.value === 'custom-surname') {
			// Enter custom surname, then generate first name
			selectedSurname = await showCustomSurnameInput(generationOptions, 'Step-by-step Character Generation - Enter Custom Surname');
			if (!selectedSurname) return;

			if (useMixedCultures) {
				// Select culture background for first name
				const firstNameCultureSelection = await showSeparateCultureSelection('First Name', 'Step-by-step Character Generation - Select First Name Culture Background');
				if (!firstNameCultureSelection) return;
				firstNameCulture = firstNameCultureSelection.culture;
			}

			selectedFirstName = await showFirstNameSelection({ ...generationOptions, culture: firstNameCulture }, 'Step-by-step Character Generation - Select First Name');
			if (!selectedFirstName) return;
		} else if (orderSelection.value === 'custom-firstname') {
			// Enter custom first name, then generate surname
			selectedFirstName = await showCustomFirstNameInput(generationOptions, 'Step-by-step Character Generation - Enter Custom First Name');
			if (!selectedFirstName) return;

			if (useMixedCultures) {
				// Select culture background for surname
				const surnameCultureSelection = await showSeparateCultureSelection('Surname', 'Step-by-step Character Generation - Select Surname Culture Background');
				if (!surnameCultureSelection) return;
				surnameCulture = surnameCultureSelection.culture;
			}

			selectedSurname = await showSurnameSelection({ ...generationOptions, culture: surnameCulture }, 'Step-by-step Character Generation - Select Surname');
			if (!selectedSurname) return;
		}

		// Step 5: Combine final name
		if (!selectedFirstName || !selectedSurname) {
			return;
		}

		let finalName: string;
		let mappedName = '';
		let originalCompositeName = '';

		if (useMixedCultures && (firstNameCulture !== surnameCulture)) {
			// Combine names with mixed culture backgrounds
			finalName = combineMixedCultureNames(selectedFirstName, selectedSurname, firstNameCulture, surnameCulture);
			originalCompositeName = finalName; // Save original composite name

			// Step 5.5: Use LLM to map composite name back to unified culture background
			mappedName = await mapMixedCultureNameWithLLM(finalName, generationOptions.culture, firstNameCulture, surnameCulture);
		} else {
			// Combine names with single culture background
			finalName = combineFirstNameAndSurname(selectedFirstName, selectedSurname, generationOptions.culture);
			originalCompositeName = finalName; // In single culture case, composite name is the final name
		}

		// Step 6: Show translation options
		const wantTranslation = await showTranslationSelection('Step-by-step Character Generation - Step 6/9: Select Translation Options');

		if (!wantTranslation) return;

		let translatedName = '';
		let translatedSurname = '';
		let translatedFirstName = '';
		let romanizedName = '';

		if (wantTranslation.value) {
			const selectedTarget = await showTargetLanguageSelection('Step-by-step Character Generation - Step 7/9: Select Target Language');

			if (!selectedTarget) return;

			try {
				showTranslationStatus('Generating surname translation');
				// Generate translation for surname
				if (selectedSurname && selectedSurname.fullName) {
					translatedSurname = await translateTextWithLLM(selectedSurname.fullName, selectedTarget);
				}

				showTranslationStatus('Generating first name translation');
				// Generate translation for first name
				if (selectedFirstName && selectedFirstName.fullName) {
					translatedFirstName = await translateTextWithLLM(selectedFirstName.fullName, selectedTarget);
				}

				hideTranslationStatus();

				// Combine translated name
				if (translatedSurname.trim() && translatedFirstName.trim()) {
					// Combine translated name according to target culture habits
					if (selectedTarget === 'Chinese' || selectedTarget === 'Japanese' || selectedTarget === 'Korean') {
						translatedName = `${translatedSurname.trim()}${translatedFirstName.trim()}`;
					} else {
						// Western languages: First Name + Surname
						translatedName = `${translatedFirstName.trim()} ${translatedSurname.trim()}`;
					}
				} else if (finalName) {
					// If separate translation fails, translate the full name
					showTranslationStatus('Generating full name translation');
					translatedName = await translateTextWithLLM(finalName, selectedTarget);
					hideTranslationStatus();
				}

			} catch (error) {
				hideTranslationStatus();
				vscode.window.showErrorMessage(`Translation failed: ${error}`);
			}
		}

		// Step 6.5: Ask whether to generate romanization for non-latin cultural backgrounds
		const needsRomanization = ['zh_CN', 'zh_TW', 'ja', 'ko', 'th', 'vi', 'ar', 'fa', 'ur', 'hi', 'ru', 'he', 'uk'];
		if (needsRomanization.includes(generationOptions.culture) ||
			needsRomanization.includes(firstNameCulture) ||
			needsRomanization.includes(surnameCulture)) {

			const wantRomanization = await showRomanizationSelection('Step-by-step Character Generation - Step 6.5/9: Romanization Options');

			if (wantRomanization?.value) {
				try {
					showTranslationStatus('Generating romanization');
					romanizedName = await generateRomanizedName(finalName, generationOptions.culture);
					hideTranslationStatus();
				} catch (error) {
					hideTranslationStatus();
					vscode.window.showErrorMessage(`Romanization failed: ${error}`);
					// Continue execution on failure, don't interrupt the whole process
				}
			}
		}

		// Step 7: Show final confirmation
		let displayFinalName = finalName;
		if (mappedName && mappedName !== finalName) {
			// If mapped name exists, let user choose which version to use
			const nameVersionChoice = await vscode.window.showQuickPick([
				{ label: `Use composite name: ${finalName}`, value: 'composite' },
				{ label: `Use mapped name: ${mappedName}`, value: 'mapped' }
			], {
				placeHolder: 'Select name version to use',
				title: 'Step-by-step Character Generation - Step 8/10: Select Name Version'
			});

			if (!nameVersionChoice) return;
			displayFinalName = nameVersionChoice.value === 'mapped' ? mappedName : finalName;
		}

		const finalChoice = await showFinalNameConfirmation(displayFinalName, translatedName, generationOptions, 'Step-by-step Character Generation - Step 9/10: Confirm Final Name');
		if (!finalChoice) return;

		// Step 8: Create character file or insert into document
		if (finalChoice.action === 'createRole') {
			let actualName = finalName;
			let allAliases: string[] = [];

			// Collect aliases for all versions
			if (originalCompositeName && originalCompositeName !== finalName) {
				allAliases.push(originalCompositeName);
			}
			if (mappedName && mappedName !== finalName && mappedName !== originalCompositeName) {
				allAliases.push(mappedName);
			}
			if (translatedName && translatedName.trim() &&
				translatedName.trim() !== finalName &&
				translatedName.trim() !== originalCompositeName &&
				translatedName.trim() !== mappedName) {
				allAliases.push(translatedName.trim());
			}
			if (romanizedName && romanizedName.trim() &&
				romanizedName.trim() !== finalName &&
				romanizedName.trim() !== originalCompositeName &&
				romanizedName.trim() !== mappedName &&
				romanizedName.trim() !== translatedName?.trim()) {
				allAliases.push(romanizedName.trim());
			}

			// Handle different translation options
			if (finalChoice.useTranslation === 'onlyTranslation' && translatedName.trim()) {
				actualName = translatedName.trim();
				// Use other versions as aliases
				if (finalName !== actualName) allAliases.unshift(finalName);
				if (originalCompositeName && originalCompositeName !== actualName && !allAliases.includes(originalCompositeName)) {
					allAliases.push(originalCompositeName);
				}
				if (mappedName && mappedName !== actualName && !allAliases.includes(mappedName)) {
					allAliases.push(mappedName);
				}
			} else if (finalChoice.useTranslation === true) {
				// Bilingual mode, keep original name, other versions as aliases
				if (translatedName.trim() && !allAliases.includes(translatedName.trim())) {
					allAliases.push(translatedName.trim());
				}
			}
			// If useTranslation is false, only use other versions as aliases

			const nameData: GeneratedName = {
				fullName: actualName,
				firstName: selectedFirstName.firstName || selectedFirstName.fullName,
				lastName: selectedSurname.lastName || selectedSurname.fullName,
				culture: generationOptions.culture,
				gender: generationOptions.gender as 'male' | 'female' | 'neutral',
				style: generationOptions.style,
				origin: 'Step-by-step Generation',
				translation: allAliases.length > 0 ? allAliases.join(', ') : undefined
			};

			// Pass all name version information for insert options
			const nameVersionData = {
				...nameData,
				originalCompositeName,
				mappedName,
				translatedName: translatedName.trim() || undefined,
				romanizedName: romanizedName.trim() || undefined
			};

			await createCharacterName(nameVersionData, generationOptions);
		} else if (finalChoice.action === 'insert') {
			await insertNameToDocument(finalName, translatedName, finalChoice.useTranslation, originalCompositeName, mappedName, romanizedName);
		}

	} catch (error) {
		vscode.window.showErrorMessage(`Step-by-step character generation failed: ${error}`);
	}
}

/**
 * Generate character name list
 */
async function generateCharacterNames(options: any): Promise<any[]> {
	await vscode.window.withProgress({
		location: vscode.ProgressLocation.Notification,
		title: 'Generating character names...',
		cancellable: false
	}, async (progress) => {
		progress.report({ increment: 0 });

		const names = await nameGeneratorService.generateNames(options);

		progress.report({ increment: 100 });
		return names;
	});

	return nameGeneratorService.generateNames(options);
}

/**
 * Combine first name and surname
 */
function combineFirstNameAndSurname(firstName: GeneratedName, surname: GeneratedName, culture: string): string {
	if (!firstName || !surname) return '';

	const givenName = firstName.firstName || firstName.fullName;
	const familyName = surname.lastName || surname.fullName;

	// Combine names according to different cultures
	if (culture === 'zh_CN' || culture === 'zh_TW') {
		// Chinese: Surname + Given Name
		return `${familyName}${givenName}`;
	} else if (culture === 'ja') {
		// Japanese: Surname + Given Name
		return `${familyName}${givenName}`;
	} else if (culture === 'ko') {
		// Korean: Surname + Given Name
		return `${familyName}${givenName}`;
	} else {
		// Western: Given Name + Surname
		return `${givenName} ${familyName}`;
	}
}

/**
 * Combine first name and surname with mixed culture background
 */
function combineMixedCultureNames(firstName: GeneratedName, surname: GeneratedName, firstNameCulture: string, surnameCulture: string): string {
	if (!firstName || !surname) return '';

	const givenName = firstName.firstName || firstName.fullName;
	const familyName = surname.lastName || surname.fullName;

	// Prioritize combining names using the culture background of the surname
	if (surnameCulture === 'zh_CN' || surnameCulture === 'zh_TW') {
		// If surname is Chinese, use Chinese format: Surname + Given Name
		return `${familyName}${givenName}`;
	} else if (surnameCulture === 'ja') {
		// If surname is Japanese, use Japanese format: Surname + Given Name
		return `${familyName}${givenName}`;
	} else if (surnameCulture === 'ko') {
		// If surname is Korean, use Korean format: Surname + Given Name
		return `${familyName}${givenName}`;
	} else {
		// If surname is Western culture, use Western format: Given Name + Surname
		return `${givenName} ${familyName}`;
	}
}

/**
 * Create character file (enhanced version, supports translation aliases and cursor insertion)
 */
async function createCharacterName(selectedName: any, generationOptions?: any): Promise<void> {
	// Get default file name from configuration
	const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper');
	let defaultFileName = cfg.get<string>('rolesFile') || 'Roles.json5';

	// If config path contains novel-helper/ prefix, remove it
	if (defaultFileName.startsWith('novel-helper/')) {
		defaultFileName = defaultFileName.substring('novel-helper/'.length);
	}

	// Use existing file selector
	const fullPath = await selectOrCreateFile(
		'Role',
		defaultFileName,
		{
			includeMd: true,
			includeOjson5: true,
			customFilter: (fileName: string) => {
				const lowerFileName = fileName.toLowerCase();
				const vocabKeywords = ['vocabulary', 'vocab', 'term', '词汇', '术语'];
				return !vocabKeywords.some(keyword => lowerFileName.includes(keyword));
			}
		}
	);

	if (!fullPath) {
		return; // User cancelled or error
	}

	// Collect character information
	const type = await vscode.window.showQuickPick(
		['Protagonist', 'Supporting Character', 'Link Character'],
		{ placeHolder: 'Select character type' }
	);
	if (!type) return;

	const affiliation = await vscode.window.showInputBox({
		placeHolder: 'Enter affiliation tag (optional)'
	});

	const description = await vscode.window.showInputBox({
		placeHolder: `Enter character intro (default: ${selectedName.fullName} - ${selectedName.origin})`
	});

	const color = await vscode.window.showInputBox({
		placeHolder: 'Enter hex color, e.g. #E60033 (optional)',
		validateInput: v => v && !/^#([0-9A-Fa-f]{6})$/.test(v) ? 'Please enter a valid #RRGGBB format' : null
	});

	// Collect aliases for all versions
	const allAliases: string[] = [];

	// Add translated name
	const translatedName = selectedName.translatedName || selectedName.translation;
	if (translatedName && translatedName.trim() && translatedName.trim() !== selectedName.fullName) {
		allAliases.push(translatedName.trim());
	}

	// Add original composite name
	if (selectedName.originalCompositeName && selectedName.originalCompositeName !== selectedName.fullName) {
		allAliases.push(selectedName.originalCompositeName);
	}

	// Add mapped name
	if (selectedName.mappedName &&
		selectedName.mappedName !== selectedName.fullName &&
		selectedName.mappedName !== selectedName.originalCompositeName &&
		!allAliases.includes(selectedName.mappedName)) {
		allAliases.push(selectedName.mappedName);
	}

	// Add romanization
	if (selectedName.romanizedName && selectedName.romanizedName.trim() &&
		selectedName.romanizedName.trim() !== selectedName.fullName &&
		selectedName.romanizedName.trim() !== selectedName.originalCompositeName &&
		selectedName.romanizedName.trim() !== selectedName.mappedName &&
		selectedName.romanizedName.trim() !== translatedName?.trim() &&
		!allAliases.includes(selectedName.romanizedName.trim())) {
		allAliases.push(selectedName.romanizedName.trim());
	}

	// Create new role object, reuse existing data structure
	const newRole: any = {
		name: selectedName.fullName,
		type,
		uuid: generateRoleNameHash(selectedName.fullName),
		gender: selectedName.gender
	};

	// If there are aliases, add to aliases
	if (allAliases.length > 0) {
		newRole.aliases = allAliases;
	}

	if (affiliation) newRole.affiliation = affiliation;
	if (description) newRole.description = description;
	else newRole.description = `${selectedName.fullName} - ${selectedName.origin}`;
	if (color) newRole.color = color;

	// Add generation metadata (expand generationOptions for traceability)
	const generationMeta = {
		...(generationOptions || {}),
		origin: selectedName.origin
	};
	for (const [key, value] of Object.entries(generationMeta)) {
		if (value === undefined || value === null || value === '') {
			continue;
		}
		const metaKey = `generation_${key[0].toUpperCase()}${key.slice(1)}`;
		(newRole as any)[metaKey] = value;
	}

	// Add generation metadata (short tag)
	newRole.origin = 'Andrea Novel Helper - Random Generation';

	// Use unified file processing function to add character
	const success = addRoleToFile(fullPath, newRole);

	if (success) {
		const fileName = path.basename(fullPath);
		vscode.window.showInformationMessage(`Added role "${selectedName.fullName}" to ${fileName}`);

		// Refresh role system and decorations
		loadRoles();
		updateDecorations();

		// Collect all available name versions for insertion options
		const nameVersions: Array<{ label: string, value: string, description?: string }> = [
			{ label: `Final Name: ${selectedName.fullName}`, value: 'final' }
		];

		if (selectedName.originalCompositeName && selectedName.originalCompositeName !== selectedName.fullName) {
			nameVersions.push({ label: `Original Composite Name: ${selectedName.originalCompositeName}`, value: 'originalComposite' });
		}

		if (selectedName.mappedName && selectedName.mappedName !== selectedName.fullName && selectedName.mappedName !== selectedName.originalCompositeName) {
			nameVersions.push({ label: `Mapped Name: ${selectedName.mappedName}`, value: 'mapped' });
		}

		if (selectedName.translatedName && selectedName.translatedName.trim()) {
			const cleanTranslation = selectedName.translatedName.trim();
			if (cleanTranslation !== selectedName.fullName && cleanTranslation !== selectedName.originalCompositeName && cleanTranslation !== selectedName.mappedName) {
				nameVersions.push({ label: `Translated Name: ${cleanTranslation}`, value: 'translated' });
			}
		}

		if (selectedName.romanizedName && selectedName.romanizedName.trim()) {
			const cleanRomanization = selectedName.romanizedName.trim();
			if (cleanRomanization !== selectedName.fullName &&
				cleanRomanization !== selectedName.originalCompositeName &&
				cleanRomanization !== selectedName.mappedName &&
				cleanRomanization !== selectedName.translatedName?.trim()) {
				nameVersions.push({ label: `Romanization: ${cleanRomanization}`, value: 'romanized' });
			}
		}

		nameVersions.push({ label: 'Do not insert', value: 'none' });

		// Ask whether to insert name at cursor position
		const insertChoice = await vscode.window.showQuickPick(nameVersions, {
			placeHolder: 'Select name version to insert',
			title: 'Insert Name into Document'
		});

		if (insertChoice && insertChoice.value !== 'none') {
			const editor = vscode.window.activeTextEditor;
			if (!editor) {
				vscode.window.showWarningMessage('No active editor');
				return;
			}

			let insertText = selectedName.fullName;

			// 根据用户选择确定要插入的文字
			switch (insertChoice.value) {
				case 'originalComposite':
					insertText = selectedName.originalCompositeName;
					break;
				case 'mapped':
					insertText = selectedName.mappedName;
					break;
				case 'translated':
					insertText = selectedName.translatedName.trim();
					break;
				case 'romanized':
					insertText = selectedName.romanizedName.trim();
					break;
				case 'final':
				default:
					insertText = selectedName.fullName;
					break;
			}

			const selection = editor.selection;
			const position = selection.isEmpty ? selection.start : selection.active;

			await editor.edit(editBuilder => {
				editBuilder.insert(position, insertText);
			});

			vscode.window.showInformationMessage(`Inserted name "${insertText}" into document`);
		}
	} else {
		vscode.window.showErrorMessage(`Failed to add role`);
	}
}

/**
 * Insert name into document (supports different translation options, romanization and all name versions)
 */
async function insertNameToDocument(
	name: string,
	translatedName: string,
	useTranslation?: boolean | string,
	originalCompositeName?: string,
	mappedName?: string,
	romanizedName?: string
): Promise<void> {
	const editor = vscode.window.activeTextEditor;
	if (!editor) {
		vscode.window.showWarningMessage('No active editor');
		return;
	}

	// Collect all available name versions
	const nameVersions: Array<{ label: string, value: string, description?: string }> = [
		{ label: `Final Name: ${name}`, value: name }
	];

	if (originalCompositeName && originalCompositeName !== name) {
		nameVersions.push({ label: `Original Composite Name: ${originalCompositeName}`, value: originalCompositeName });
	}

	if (mappedName && mappedName !== name && mappedName !== originalCompositeName) {
		nameVersions.push({ label: `Mapped Name: ${mappedName}`, value: mappedName });
	}

	if (translatedName && translatedName.trim()) {
		const cleanTranslation = translatedName.trim();
		if (cleanTranslation !== name && cleanTranslation !== originalCompositeName && cleanTranslation !== mappedName) {
			nameVersions.push({ label: `Translated Name: ${cleanTranslation}`, value: cleanTranslation });
		}
	}

	if (romanizedName && romanizedName.trim()) {
		const cleanRomanization = romanizedName.trim();
		if (cleanRomanization !== name &&
			cleanRomanization !== originalCompositeName &&
			cleanRomanization !== mappedName &&
			cleanRomanization !== translatedName?.trim()) {
			nameVersions.push({ label: `Romanization: ${cleanRomanization}`, value: cleanRomanization });
		}
	}

	let insertText = name;

	if (useTranslation === 'onlyTranslation' && translatedName && translatedName.trim()) {
		// Use translation name only
		insertText = translatedName.trim();
	} else if (useTranslation === true && nameVersions.length > 1) {
		// If multiple versions exist, let user choose
		const selectedVersion = await vscode.window.showQuickPick(nameVersions, {
			placeHolder: 'Select name version to insert'
		});

		if (!selectedVersion) {
			return;
		}
		insertText = selectedVersion.value;
	} else if (nameVersions.length > 1 && (useTranslation === undefined || useTranslation === true)) {
		// If multiple versions exist but not explicitly specified, let user choose
		const selectedVersion = await vscode.window.showQuickPick(nameVersions, {
			placeHolder: 'Select name version to insert'
		});

		if (!selectedVersion) {
			return;
		}
		insertText = selectedVersion.value;
	}
	// If useTranslation is false or only one version, use default value

	const selection = editor.selection;
	const position = selection.isEmpty ? selection.start : selection.active;

	await editor.edit(editBuilder => {
		editBuilder.insert(position, insertText);
	});

	vscode.window.showInformationMessage(`Inserted name "${insertText}" into document`);
}
