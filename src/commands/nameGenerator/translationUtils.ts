import * as vscode from 'vscode';
import { translateTextWithClientLLM } from '../../typo/typoClientLLM';
import { showTranslationStatus, hideTranslationStatus } from '../../typo/typoService';

/**
 * Improved name translation function to ensure translation results follow target language conventions
 */
export async function translateTextWithLLM(text: string, targetLanguage: string): Promise<string> {
	try {
		// Build improved translation prompt
		const prompt = `Please translate the following name into an authentic ${targetLanguage} name:

Original: ${text}

Translation requirements:
1. The translation result must completely use ${targetLanguage}
2. If the target is Chinese, pure Chinese characters must be used; do not use Japanese, English, or other characters
3. Maintain the cultural characteristics and meaning of the name
4. If it is a Japanese name, when translating to Chinese, you can choose:
   - Paraphrase (retain meaning)
   - Transliterate (use Chinese character pronunciation)
   - Combine both Chinese surname and Chinese first name
5. Only return the translation result, no explanation needed
6. If the target is a Western language, follow the convention of [First Name] [Surname]

Examples:
- 安田アニー → 安田安妮 or 安田安倪
- 佐藤誠 → 佐藤诚 or 左藤诚
- Smith约翰 → John Smith

Please translate directly:`;

		const result = await translateTextWithClientLLM(prompt, targetLanguage);

		// Clean result, only take the first line or first valid translation
		const cleanedResult = result.trim().split('\n')[0].trim();
		return cleanedResult || text; // If translation fails, return original text

	} catch (error) {
		console.error('Name translation failed:', error);
		return text; // Return original text on failure
	}
}

/**
 * Convert non-Roman names to Romanization
 */
export async function generateRomanizedName(name: string, culture: string): Promise<string> {
	try {
		// Build LLM prompt
		const prompt = `Please convert the following ${culture} name to Romanization (using standard Romanization systems):

Name: ${name}

Requirements:
1. Use standard Romanization systems
2. Chinese uses Hanyu Pinyin with tone marks
3. Japanese uses Hepburn Romanization
4. Korean uses Revised Romanization of Korean
5. Only return the Romanized result, no other explanation

Examples:
- 张三 → Zhāng Sān
- 佐藤誠 → Satō Makoto
- 김철수 → Gim Cheol-su

Please return the Romanized result directly:`;

		const romanizedResult = await translateTextWithClientLLM(prompt, 'English');

		// Clean result, only take the first line or first valid Romanization
		const cleanedResult = romanizedResult.trim().split('\n')[0].trim();
		return cleanedResult || name; // If Romanization fails, return original name

	} catch (error) {
		console.error('Romanization failed:', error);
		return name; // Return original name on failure
	}
}

/**
 * Use LLM to map mixed culture names back to a unified culture background
 */
export async function mapMixedCultureNameWithLLM(
	compositeName: string,
	targetCulture: string,
	firstNameCulture: string,
	surnameCulture: string
): Promise<string> {
	try {
		// Build LLM prompt
		const prompt = `Please map the following mixed culture name to a ${targetCulture === 'zh_CN' ? 'Chinese' : targetCulture === 'ja' ? 'Japanese' : targetCulture === 'ko' ? 'Korean' : targetCulture} style name:

Name: ${compositeName}
Surname Culture: ${surnameCulture}
First Name Culture: ${firstNameCulture}

Requirements:
1. Maintain the recognizability and memory points of the name
2. Adapt to the naming conventions of ${targetCulture === 'zh_CN' ? 'Chinese' : targetCulture === 'ja' ? 'Japanese' : targetCulture === 'ko' ? 'Korean' : targetCulture} names
3. For Japanese or Korean names, you can retain some original features
4. Only return the mapped name, no other explanation

Examples:
- 御門マリア -> 御门玛丽 or 御门玛利亚
- 李John -> 李约翰 or 李约翰逊
- Smith明 -> 史密斯明 or 史密斯阿明

Please return the mapping result directly:`;

		showTranslationStatus('Mapping culture');
		const mappedResult = await translateTextWithClientLLM(prompt, targetCulture === 'zh_CN' ? 'Chinese' : 'Japanese');
		hideTranslationStatus();

		// Clean result, only take the first line or first valid name
		const cleanedResult = mappedResult.trim().split('\n')[0].trim();
		return cleanedResult || compositeName; // If mapping fails, return original name

	} catch (error) {
		hideTranslationStatus();
		console.error('Culture mapping failed:', error);
		return compositeName; // Return original name on failure
	}
}
