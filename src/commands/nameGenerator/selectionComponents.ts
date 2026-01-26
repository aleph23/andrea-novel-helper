import * as vscode from 'vscode';
import { nameGeneratorService } from '../../services/nameGeneratorService';
import { NameGenerationOptions, GeneratedName } from '../../types/names';
import { translateTextWithLLM, generateRomanizedName } from './translationUtils';
import { showTranslationSelection, showTargetLanguageSelection } from './uiComponents';
import { showTranslationStatus, hideTranslationStatus } from '../../typo/typoService';

/**
 * Show surname selection interface
 */
export async function showSurnameSelection(options: NameGenerationOptions, title?: string): Promise<GeneratedName | undefined> {
	try {
		await vscode.window.withProgress({
			location: vscode.ProgressLocation.Notification,
			title: 'Generating surnames...',
			cancellable: false
		}, async (progress) => {
			progress.report({ increment: 0 });
			return new Promise<void>(resolve => setTimeout(resolve, 500));
		});

		const surnames = await nameGeneratorService.generateSurnames({ ...options, count: 10 });

		const surnameOptions = surnames.map((surname, index) => ({
			label: surname.fullName,
			description: `${surname.culture} | ${surname.style}`,
			detail: `Surname: ${surname.fullName} | Origin: ${surname.origin}`,
			surname: surname
		}));

		surnameOptions.unshift({ label: '🎲 Regenerate Surnames', value: 'regenerate' } as any);

		const selectedSurname = await vscode.window.showQuickPick(surnameOptions, {
			placeHolder: 'Select surname',
			title: title || 'Select Surname'
		});

		if (!selectedSurname) return undefined;

		if ('value' in selectedSurname && selectedSurname.value === 'regenerate') {
			return await showSurnameSelection(options, title);
		}

		return 'surname' in selectedSurname ? selectedSurname.surname : undefined;
	} catch (error) {
		vscode.window.showErrorMessage(`Surname generation failed: ${error}`);
		return undefined;
	}
}

/**
 * Show first name selection interface
 */
export async function showFirstNameSelection(options: NameGenerationOptions, title?: string): Promise<GeneratedName | undefined> {
	try {
		await vscode.window.withProgress({
			location: vscode.ProgressLocation.Notification,
			title: 'Generating first names...',
			cancellable: false
		}, async (progress) => {
			progress.report({ increment: 0 });
			return new Promise<void>(resolve => setTimeout(resolve, 500));
		});

		const firstNames = await nameGeneratorService.generateFirstNames({ ...options, count: 10 });

		const nameOptions = firstNames.map((firstName, index) => ({
			label: firstName.fullName,
			description: `${firstName.culture} | ${firstName.gender} | ${firstName.style}`,
			detail: `First Name: ${firstName.fullName} | Origin: ${firstName.origin}`,
			firstName: firstName
		}));

		nameOptions.unshift({ label: '🎲 Regenerate Names', value: 'regenerate' } as any);

		const selectedFirstName = await vscode.window.showQuickPick(nameOptions, {
			placeHolder: 'Select first name',
			title: title || 'Select First Name'
		});

		if (!selectedFirstName) return undefined;

		if ('value' in selectedFirstName && selectedFirstName.value === 'regenerate') {
			return await showFirstNameSelection(options, title);
		}

		return 'firstName' in selectedFirstName ? selectedFirstName.firstName : undefined;
	} catch (error) {
		vscode.window.showErrorMessage(`First name generation failed: ${error}`);
		return undefined;
	}
}

/**
 * Show character name selection interface (enhanced version, supports translation and cursor insertion)
 */
export async function showCharacterNameSelection(
	names: any[],
	generationOptions: any,
	wantTranslation?: { value: boolean },
	targetLang?: string
): Promise<any | undefined> {
	// If first call, need to ask for translation options
	if (wantTranslation === undefined) {
		// Step 1: Ask if translation aliases are needed
		wantTranslation = await showTranslationSelection('Random Character Generation - Step 4/6: Select Translation Options');

		if (!wantTranslation) return undefined;
	}

	// Step 2: If translation needed and target language not selected yet, ask for target language
	if (wantTranslation.value && !targetLang) {
		targetLang = await showTargetLanguageSelection('Random Character Generation - Step 5/6: Select Target Language');

		if (!targetLang) return undefined;
	}

	// Step 3: Generate translation for all names (if needed)
	const namesWithTranslations = [];
	if (wantTranslation.value && targetLang) {
		try {
			showTranslationStatus('Generating name translations');
			for (const name of names) {
				try {
					const translated = await translateTextWithLLM(name.fullName, targetLang);
					namesWithTranslations.push({
						...name,
						translatedName: translated.trim()
					});
				} catch {
					// If single name translation fails, use empty string
					namesWithTranslations.push({
						...name,
						translatedName: ''
					});
				}
			}
			hideTranslationStatus();
		} catch (error) {
			hideTranslationStatus();
			vscode.window.showErrorMessage(`Translation failed: ${error}`);
			return undefined;
		}
	} else {
		// No translation needed, use original names directly
		namesWithTranslations.push(...names.map(name => ({ ...name, translatedName: '' })));
	}

	// Step 4: Build selection list, first item is regenerate
	type NameOption = { label: string; description: string; detail: string; name: any; index: number } | { label: string; value: string };

	const nameOptions: NameOption[] = [
		{ label: '🎲 Regenerate', value: 'regenerate' },
		...namesWithTranslations.map((name, index) => ({
			label: name.alternativeFullName || name.fullName, // For Japanese names, show version with space
			description: `${name.culture} | ${name.gender} | ${name.style}`,
			detail: wantTranslation.value && name.translatedName
				? `Translation: ${name.translatedName} | First Name: ${name.firstName}${name.lastName ? ` | Surname: ${name.lastName}` : ''} | Origin: ${name.origin}`
				: `First Name: ${name.firstName}${name.lastName ? ` | Surname: ${name.lastName}` : ''} | Origin: ${name.origin}`,
			name: name,
			index: index
		}))
	];

	const selectedName = await vscode.window.showQuickPick(nameOptions, {
		placeHolder: 'Select character name to create (first item to regenerate)',
		title: `Random Character Generation - Step 6/6: Select Final Name${wantTranslation.value ? ` (Target Language: ${targetLang})` : ''}`
	});

	if (!selectedName) return undefined;

	if ('value' in selectedName && selectedName.value === 'regenerate') {
		// Regenerate (keep previous translation choice, don't ask again)
		const newNames = await nameGeneratorService.generateNames(generationOptions);
		return await showCharacterNameSelection(newNames, generationOptions, wantTranslation, targetLang);
	}

	// Step 5: Ask how to handle selected name
	const actionOptions = [
		{ label: 'Create Role File', value: 'createRole' },
		{ label: 'Insert Name at Cursor', value: 'insert' }
	];

	const action = await vscode.window.showQuickPick(actionOptions, {
		placeHolder: 'Select how to handle the selected name',
		title: 'Handle Selected Name'
	});

	if (!action) return undefined;

	if (action.value === 'insert') {
		// Insert directly at cursor
		const editor = vscode.window.activeTextEditor;
		if (!editor) {
			vscode.window.showWarningMessage('No active editor');
			return undefined;
		}

		// Ensure selectedName has name property
		if (!('name' in selectedName)) {
			vscode.window.showErrorMessage('Selected name format error');
			return undefined;
		}

		// For Japanese names, use non-space version for insertion
		let finalName = selectedName.name.fullName;

		if (wantTranslation.value && selectedName.name.translatedName) {
			// If translation exists, ask which version to use
			const nameChoice = await vscode.window.showQuickPick([
				{ label: `Use Original Name: ${finalName}`, value: 'original' },
				{ label: `Use Translation: ${selectedName.name.translatedName}`, value: 'translated' },
				{ label: `Use Both: ${finalName} (${selectedName.name.translatedName})`, value: 'both' }
			], {
				placeHolder: 'Select name version to insert'
			});

			if (!nameChoice) return undefined;

			switch (nameChoice.value) {
				case 'translated':
					finalName = selectedName.name.translatedName;
					break;
				case 'both':
					finalName = `${finalName} (${selectedName.name.translatedName})`;
					break;
			}
		}

		const selection = editor.selection;
		const position = selection.isEmpty ? selection.start : selection.active;

		await editor.edit(editBuilder => {
			editBuilder.insert(position, finalName);
		});

		vscode.window.showInformationMessage(`Inserted name "${finalName}" into document`);
		return undefined; // Don't create role file
	}

	// Default behavior: Create role file
	// Ensure selectedName has name property
	if (!('name' in selectedName)) {
		vscode.window.showErrorMessage('Selected name format error');
		return undefined;
	}
	return selectedName.name;
}

/**
 * Show name selection interface
 */
export async function showNameSelection(names: any[]): Promise<void> {
	if (names.length === 0) {
		vscode.window.showInformationMessage('No names generated');
		return;
	}

	const nameOptions = names.map((name, index) => ({
		label: name.fullName,
		description: `${name.culture} | ${name.gender} | ${name.style}`,
		detail: `First Name: ${name.firstName}${name.lastName ? ` | Surname: ${name.lastName}` : ''} | Origin: ${name.origin}`,
		name: name
	}));

	const selected = await vscode.window.showQuickPick(nameOptions, {
		placeHolder: `Generated ${names.length} names, select names to use`,
		canPickMany: true
	});

	if (selected && selected.length > 0) {
		const selectedNames = selected.map(s => s.name.fullName);
		const action = await vscode.window.showQuickPick([
			{ label: 'Copy to Clipboard', value: 'clipboard' },
			{ label: 'Insert into Current Document', value: 'insert' },
			{ label: 'Show Detailed Options', value: 'details' }
		], {
			placeHolder: 'Select how to handle the selected name',
			canPickMany: false
		});

		if (action) {
			switch (action.value) {
				case 'clipboard':
					await vscode.env.clipboard.writeText(selectedNames.join('\n'));
					vscode.window.showInformationMessage(`Copied ${selectedNames.length} names to clipboard`);
					break;

				case 'insert':
					await insertNamesToDocument(selectedNames);
					break;

				case 'details':
					await showNameDetails(selected.map(s => s.name));
					break;
			}
		}
	}
}

/**
 * Insert names into current document
 */
async function insertNamesToDocument(names: string[]): Promise<void> {
	const editor = vscode.window.activeTextEditor;
	if (!editor) {
		vscode.window.showWarningMessage('No active editor');
		return;
	}

	const selection = editor.selection;
	const position = selection.isEmpty ? selection.start : selection.active;

	await editor.edit(editBuilder => {
		names.forEach((name, index) => {
			if (index > 0) {
				editBuilder.insert(position, '\n');
			}
			editBuilder.insert(position, name);
		});
	});

	vscode.window.showInformationMessage(`Inserted ${names.length} names into document`);
}

/**
 * Show name detailed information
 */
async function showNameDetails(names: any[]): Promise<void> {
	const panel = vscode.window.createWebviewPanel(
		'nameDetails',
		'Name Details',
		vscode.ViewColumn.One,
		{}
	);

	const html = `
	<!DOCTYPE html>
	<html lang="en">
	<head>
		<meta charset="UTF-8">
		<meta name="viewport" content="width=device-width, initial-scale=1.0">
		<title>Name Details</title>
		<style>
			body { font-family: var(--vscode-font-family); padding: 20px; }
			.name-item { margin-bottom: 20px; padding: 15px; border: 1px solid var(--vscode-panel-border); border-radius: 5px; }
			.full-name { font-size: 18px; font-weight: bold; margin-bottom: 10px; color: var(--vscode-editor-foreground); }
			.details { font-size: 14px; color: var(--vscode-descriptionForeground); }
			.detail-item { margin: 5px 0; }
		</style>
	</head>
	<body>
		<h2>Name Details</h2>

		<div class="stats-section">
			<div class="name-item">
				<div class="full-name">${name.fullName}</div>
				<div class="details">
					<div class="detail-item"><strong>First Name:</strong> ${name.firstName}</div>
					${name.lastName ? `<div class="detail-item"><strong>Surname:</strong> ${name.lastName}</div>` : ''}
					<div class="detail-item"><strong>Culture:</strong> ${name.culture}</div>
					<div class="detail-item"><strong>Gender:</strong> ${name.gender}</div>
					<div class="detail-item"><strong>Style:</strong> ${name.style}</div>
					<div class="detail-item"><strong>Origin:</strong> ${name.origin}</div>
				</div>
			</div>
		`).join('')}
	</body>
	</html>
	`;

	panel.webview.html = html;
}

/**
 * Show final name confirmation interface
 */
export async function showFinalNameConfirmation(
	finalName: string,
	translatedName: string,
	generationOptions: any,
	title?: string
): Promise<{ action: string, useTranslation?: boolean | string } | undefined> {
	const displayOptions: Array<{ label: string, value: string, useTranslation: boolean | string }> = [
		{ label: `Create Role File: ${finalName}`, value: 'createRole', useTranslation: false },
		{ label: `Insert Name at Cursor: ${finalName}`, value: 'insert', useTranslation: false }
	];

	if (translatedName && translatedName.trim()) {
		displayOptions.push(
			{ label: `Create Role File: ${finalName} (${translatedName})`, value: 'createRole', useTranslation: true },
			{ label: `Insert Bilingual Name: ${finalName} (${translatedName})`, value: 'insert', useTranslation: true },
			{ label: `Use Translation Only: ${translatedName}`, value: 'createRole', useTranslation: 'onlyTranslation' },
			{ label: `Insert Translation Only: ${translatedName}`, value: 'insert', useTranslation: 'onlyTranslation' }
		);
	}

	const finalAction = await vscode.window.showQuickPick(displayOptions, {
		placeHolder: 'Confirm final name and handle method',
		title: title || 'Confirm Final Name'
	});

	if (!finalAction) return undefined;

	const action = finalAction.value.includes('createRole') ? 'createRole' : 'insert';
	return { action, useTranslation: finalAction.useTranslation };
}
