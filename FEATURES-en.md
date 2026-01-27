# Andrea Novel Helper Feature List

This document is organized based on `README.md' and `CHANGELOG.md` and summarizes the core functions and features of Andrea Novel Helper.

## ✒️ The Core Writing Experience

### Smart statistics and analytics
- **Real-time word counting**: Supports CJK character and English word counting, providing multiple statistical standards (with/without punctuation/word counting).
- **Write Speed Monitor**: Displays CPM (characters per minute) or CPH (characters per hour) in real time.
- **Statistics Dashboard**: Visualize today and historical writing duration, word count, average speed, and activity trends.
- **Status bar customization**: Supports three display modes: detailed, semi-compact, and compact.

### Typography and Auxiliary
- **Smart Formatting**:
  - **Smart Carriage Return**: Smart Paragraph Wrap.
  - **Smart brackets**: pairs of symbols automatically complete and bounce.
  - **Auto-Blanks**: The command `andrea.formatDocument.addBlanks` automatically fills the blank lines between segments.
  - **Layout settings**: Customize paragraph head/end punctuation rules.
- **Typo detection**: Built-in typo statistics and recognition.
- **LLM Translation**: A fast translation tool based on a large model that supports replacing selections or copying results.

### Quick Setup Panel
- **One-stop management**: Adjust common writing options without drilling down into VS Code settings by invoking the aggregate menu with the command `andrea.quickSettings` or the status bar button.
- **Feature highlights**:
  - **Typography & Appearance**: Quickly toggle between automatic line wrapping, first line indentation, segment blank lines, small maps, and scroll wheel zoom.
  - **Font Management**: Provides graphical editor font family management tools.
  - **Smart Assist**: One-click start-stop smart carriage return, smart brackets, smart group lock.
  - **Statistical Configuration**: Adjust word count units, status bar mode, and milestone reminders.
  - **Rule management**: graphical management `.wcignore` ignores rules.

### Reading and previewing
- **Sidebar preview**: Supports live preview in Markdown and TXT formats.
- **Personalized reading**: Supports theme and font settings for custom preview interfaces.
- **Outline view**: Supports lazy loading outline generation, providing double outline auxiliary writing.

### Annotation system
- **Separate sidebar**: A dedicated annotation management view that supports summarization, redirection, and quick processing.
- **Brushwork management**: Easy to record and track plot brushwork.

## 🌍 Setting Sets and Worldview Building (Package Manager)

### Multi-format Resource Management
- **Unified Management**: Unified management of roles, sensitive words, vocabulary, and regular rules through the "Package" concept.
- **Format compatible**:
  - **JSON5 (recommended)**: Supports complex structures and all fields, provides a**visual role editor**, and can be managed without manual code (manual editing is also supported).
  - **Markdown (recommended)**: Supports complex roles for documented settings.
  - **TXT**: Only role names (one per line) are supported for quick bulk import of external lists.

### Unified Object Model
This plugin uses a unified**Role Object**model to manage all setting elements.Whether it is a character, a sensitive word, a proprietary vocabulary, or a regular rule, it is essentially a character object with different `type` attributes.

- **General features**:
  - **Code Level Navigation Experience**:
    - **Go to Definition**: Jump to the source file definition of the character/vocabulary with one click, just like viewing the code definition.
    - **Find All References**: Find where the role appears in all chapters to support list jumps.
  - **Smart Completion and Highlighting**: All types of objects support autocompletion and text highlighting.
  - **Visual Editing**: Provides a unified graphical card editor.
  - **Citation Analysis**: Supports citation indexing, thermograms, and bubble charts to analyze the distribution of objects in a document.

- **Type-specific support**:
  - **Role (Type: protagonist/supporting role, etc.)**:
    - Supports aliases, colors, affiliations, and arbitrary custom fields.
    - Supports UUID
### Live Auxiliary View
- **Current Post Role View**:
  - Displays objects such as roles, vocabulary, etc. that appear in the current editor document in real time.
  - **Custom taxonomy**: Supports grouping by type, faction, and other custom taxonomies to clearly grasp the character relationships involved in the current chapter.
  - Dual entry: Supports display in the sidebar or explorer.

### Relationships and Timelines
- **Role diagram**:
  - Visual drag-and-drop editing.
  - Supports node filtering, filtering, and style customization.
  - Supports` .rjson5 `relational file format.
- **Timeline Editor**:
  - Supports nested nodes (parent-child events).
  - Precise time control (ISO 8601 standard).
  - Drag to adjust layout.

## 📂 Project & Document Management

### Writing Explorer
- **Focused View**: Replaces the native explorer and shows only writing-related files.
- **Flexible Sorting**: Supports manual drag-and-drop sorting (sparse index generation) or automatic sorting.
- **Catalog aggregation**: Automatic aggregation calculates the total number of words in a catalog.
- **File Tracking**: A high-performance file tracking system based on a sharded database.

### Cloud Sync (WebDAV) WIP
- **Multi-Account Support**: Configure multiple WebDAV accounts.
- **Real-time sync**: The status bar shows sync progress and status in real time.
- **Visual management**: Separate WebDAV file tree view with sync control panel.
- **Conflict handling**: Handle local and cloud file conflicts intelligently.

### Project Configuration
- **Initialization Wizard**: One-click generation of project structure, configuration files, and ignore rules (`.gitignore`, `.wcignore`).

## 🤖 Automation & Scaling
### User scripts and MCP runtime
- **User Scripting System**: Built-in script runner that allows users to write custom script extensions.
- **Model Context Protocol (MCP) support**:
  - When MCP is integrated, external tools and services can be invoked.
  - **Automatically publish scenarios**: Scriptable chapters**automatically published to novel websites**in conjunction with browser automation tools such as Puppeteer/Playwright via MCP.
  - One-click sidebar management.

### Typography Export
- **High quality output**: Export PDFs, images (PNG/SVG) based on Typst engine.
- **Template system**: Built-in multiple templates (such as forum bodies) to support custom template development.
- **Smart conversion**: Markdown syntax is automatically converted to Typst format, supporting automatic processing of image paths.

### Other Exports
- **Plain Text Export**: Export chapters or full text in TXT format with one click.

---
* Document generated on: 11/20/2025 (based on v0.4.33) *