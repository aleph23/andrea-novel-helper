import * as vscode from 'vscode';

/**
 * Show statistics dialog
 */
export async function showStatsDialog(stats: any): Promise<void> {
	const panel = vscode.window.createWebviewPanel(
		'nameStats',
		'Name Generation Statistics',
		vscode.ViewColumn.One,
		{}
	);

	const html = `
	<!DOCTYPE html>
	<html lang="en">
	<head>
		<meta charset="UTF-8">
		<meta name="viewport" content="width=device-width, initial-scale=1.0">
		<title>Name Generation Statistics</title>
		<style>
			body { font-family: var(--vscode-font-family); padding: 20px; }
			.stats-section { margin-bottom: 30px; }
			.stats-title { font-size: 16px; font-weight: bold; margin-bottom: 15px; color: var(--vscode-editor-foreground); }
			.stat-item { display: flex; justify-content: space-between; margin: 8px 0; padding: 5px 0; border-bottom: 1px solid var(--vscode-panel-border); }
			.stat-label { color: var(--vscode-descriptionForeground); }
			.stat-value { font-weight: bold; color: var(--vscode-editor-foreground); }
		</style>
	</head>
	<body>
		<h2>Name Generation Statistics</h2>

		<div class="stats-section">
			<div class="stats-title">Overall Statistics</div>
			<div class="stat-item">
				<span class="stat-label">Total Generations:</span>
				<span class="stat-value">${stats.totalGenerated}</span>
			</div>
		</div>

		<div class="stats-section">
			<div class="stats-title">By Culture</div>
			${Object.entries(stats.byCulture).map(([culture, count]) => `
				<div class="stat-item">
					<span class="stat-label">${culture}:</span>
					<span class="stat-value">${count}</span>
				</div>
			`).join('')}
		</div>

		<div class="stats-section">
			<div class="stats-title">By Gender</div>
			${Object.entries(stats.byGender).map(([gender, count]) => `
				<div class="stat-item">
					<span class="stat-label">${gender}:</span>
					<span class="stat-value">${count}</span>
				</div>
			`).join('')}
		</div>

		<div class="stats-section">
			<div class="stats-title">By Style</div>
			${Object.entries(stats.byStyle).map(([style, count]) => `
				<div class="stat-item">
					<span class="stat-label">${style}:</span>
					<span class="stat-value">${count}</span>
				</div>
			`).join('')}
		</div>
	</body>
	</html>
	`;

	panel.webview.html = html;
}
