# Enhanced Random Role Generation Workflow

## Functional overview

This document describes the enhanced random role generation workflow for the Andrea Novel Helper plugin, which integrates translation functionality, alias support, and cursor insertion.

## Workflow Steps

### 6-step full workflow

1. **Step 1**: Select Cultural Context
   - **Asian languages**: Chinese (Simplified/Traditional), Japanese, Korean, Thai, Vietnamese, Indonesian, Hindi, Arabic, Hebrew
   - **European languages**:
     - **English**: US, UK, Australia, Canada, Ireland, India, South Africa
     - **French**: France, Canada, Belgium, Switzerland, Luxembourg, Senegal
     - **German**: Germany, Austria, Switzerland
     - **Spanish**: Spain, Mexico
     - **Italian**: Italy
     - **Portuguese**: Brazil, Portugal
     - **Russian**: Russia, Ukraine
     - **Nordic**: Sweden, Norway, Denmark, Finland, Iceland
     - **Dutch**: Netherlands, Belgium
     - **Eastern European languages**: Poland, Czech Republic, Hungary, Croatia, Romania, Slovakia
     - **Southern European languages**: Greece, Turkey
   - **Fantasy Style**: supports multiple fantasy naming styles
   - Each culture supports different styles (modern, classic, fantasy, sci-fi, history, etc.)

2. **Step 2**: Select Gender
   - Male, Female, Neutral, Random

3. **Step 3**: Choose your style
   - Provide stylistic options based on cultural background

4. **Step 4**: Select translation options (new)
   - Ask if you want to add a localized translation alias for the generated name
   - Option to use only the original name or generate a translation

5. **Step 5**: Select the target language (if translation is needed)
   - Multiple target languages supported: Chinese, English, Japanese, German, French, Korean, Traditional Chinese, Latin, Greek
   - Batch translation using existing LLM translation system

6. **Step 6**: Select the final name and select the processing method
   - Displays the list of generated names, starting with the "🎲Regenerate" option
   - Show original and translated names (if generated)
   - Option to create a character file or insert directly into the cursor position

## Key Enhancements

### 1. Translation integration
- Using the existing `translateTextWithClientLLM` translation system
- Batch create translations for all generated names
- Show Translation Status Indicator
- Supports translation error handling

### 2. Smart Alias Generation
- Automatically add translation names to the role's `aliases` array
- Add aliases only if the translated name exists
- Keep original name as primary name

### 3. Flexible insertion options
- **Direct insert mode**: inserts directly to the cursor position after selecting a name
- **Role file mode**: create a full role file and optionally insert it later
- **Multiple insertions**: original name, translated name, bilingual version (original name (translated name))

### 4. Regeneration Function
- Provide "🎲Regenerate" as the first item in the name selection list
- **Smart state retention**: retains previous translation selection and target language when regenerating, avoiding repetitive inquiries
- Quickly regenerate new name options
- One-time setup, multiple-use optimized experience

### 5. User-friendly interface
- Clear step instructions (step x/6)
- Detailed name information display (culture, gender, style, origin, translation)
- Smart option to disable (e.g. disable translation related option when no translation is available)

## Technical implementation

### Strategic System Architecture
- **Custom tactics**: Chinese, Japanese, fantasy style with dedicated tactics classes
- **Universal Faker Strategy**: All other cultures use a unified `FakerLocaleStrategy`
- **Fallback strategies**: Last safeguard when all strategies fail

### Faker localization support
- 70 + localization support with faker libraries
- Automatically map culture code to faker localization module
- Smart formatting: name formats of different cultures (use of spaces, etc.)

### First name formatting rules
- Chinese/Japanese: Last name + First name (no spaces), e.g. "Li Ming", "Makoto Sato"
- European languages: first name + last name (with spaces) e.g. "John Smith"
- Other languages: automatic formatting according to local customs

### Modification of key documents
- `src/commands/nameGeneratorCommands.ts`: main workflow implementation
- `src/typo/typoClientLLM.ts`: Export `getClientCfg` function
- `src/typo/typoService.ts`: Export translation status function

### Core functions
1. `showCharacterNameSelection ()`: Enhanced name selection interface
2. `createCharacterName ()`: character creation with support for translating aliases and cursor insertion

### Translation Integration
- Multiplex the existing `translateTextWithClientLLM` function
- Use `showTranslationStatus` and `hideTranslationStatus` to show progress
- Batch translation of all candidate names

## Role file format

The generated role file contains the following fields:

```json5
{
  name: "Original Name",
  aliases: ["Translation name"],//if a translation is generated
  type: "Hero",
  uuid: "Unique Identifier",
  gender: "Gender",
  affiliation: "Dependent Label",//optional
  description: "Role Profile",
  color: "# color code",//optional
  origin: "Andrea Novel Helper - Randomly Generated"
}
```

Note: The `generationOptions` field is no longer saved to the character file, keeping the file clean.

## Usage scenarios

### 1. Novel Creation
- Quickly generate role names for multicultural backgrounds
- Prepare role aliases for different language versions
- Insert directly into the authoring document

### 2. Game Design
- Create diverse character naming
- Support for localized versions of aliases
- Quickly populate role databases

### 3. Internationalization Project
- Generate Multilingual Role Names
- Provide a localized version while keeping the original name
- Easy content adaptation in different languages

## Configuration requirements

- LLM translation needs to be configured (`AndreaNovelHelper.typo.clientLLM.enabled: true`)
- Translation target language list needs to be set (`AndreaNovelHelper.translate.targets`)
- Default target language needs to be specified (`AndreaNovelHelper.translate.defaultTarget`)

## Permissions and Compatibility

- Compatible with existing role management system
- Reuse existing file selectors and role file formats
- Does not affect existing name generation capabilities
- Supports all existing cultural and style options