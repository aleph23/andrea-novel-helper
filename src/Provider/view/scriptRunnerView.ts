/* eslint-disable semi */
import * as vscode from 'vscode'
import * as fs from 'fs'
import * as path from 'path'
import { runScriptWithContext, getScriptOutputChannel } from '../../mcp/runtimeEnhanced'
import { getClientOptionsFromConfig, getClientOptionsByName, openMcpConfig, listServerStatuses, setServersEnabled, getEnabledServerNames, getConfigChangeEmitter, readMcpConfig, getMcpConfigPath } from '../../mcp/config'

class ScriptItem extends vscode.TreeItem {
  constructor(public fullPath: string, label: string, collapsibleState: vscode.TreeItemCollapsibleState) {
    super(label, collapsibleState)
    this.resourceUri = vscode.Uri.file(fullPath)
    const isDir = fs.existsSync(fullPath) && fs.statSync(fullPath).isDirectory()
    this.contextValue = isDir ? 'andrea.script.dir' : 'andrea.script.file'
    this.iconPath = isDir ? new vscode.ThemeIcon('folder') : new vscode.ThemeIcon('file-code')
    // Files can be clicked to open, directories can be right-clicked to create new scripts
    if (!isDir) {
      this.command = { command: 'andrea.scripts.open', title: 'Open', arguments: [this] }
    }
  }
}

class NewScriptItem extends vscode.TreeItem {
  constructor(public baseDir: string) {
    super('New Script...', vscode.TreeItemCollapsibleState.None)
    this.contextValue = 'andrea.script.newItem'
    this.iconPath = new vscode.ThemeIcon('new-file')
    this.command = { command: 'andrea.scripts.newScript', title: 'New Script', arguments: [new ScriptItem(baseDir, baseDir, vscode.TreeItemCollapsibleState.None)] }
  }
}

class ServersRootItem extends vscode.TreeItem {
  public fullPath: string  // Add fullPath property for compatibility with ScriptItem type
  constructor(public baseDir: string) {
    super('MCP Servers', vscode.TreeItemCollapsibleState.Collapsed)
    this.fullPath = baseDir  // 设置 fullPath
    // Point to MCP configuration file instead of script directory
    const mcpConfigPath = getMcpConfigPath()
    this.resourceUri = vscode.Uri.file(mcpConfigPath)
    this.contextValue = 'andrea.mcp.servers.root'
    this.iconPath = new vscode.ThemeIcon('plug')
  }
}

class ServerItem extends vscode.TreeItem {
  constructor(public name: string, public enabled: boolean, public serverUrl?: string) {
    super(name, vscode.TreeItemCollapsibleState.None)
    this.contextValue = enabled ? 'andrea.mcp.server.enabled' : 'andrea.mcp.server.disabled'
    this.iconPath = new vscode.ThemeIcon(enabled ? 'check' : 'circle-slash')
    this.command = { command: 'andrea.scripts.toggleSingleServer', title: 'Toggle', arguments: [this] }
    // Use actual MCP server URL, if no URL then use default format
    this.resourceUri = serverUrl ? vscode.Uri.parse(serverUrl) : vscode.Uri.parse(`mcp-server://${name}`)
  }
}

export class ScriptTreeProvider implements vscode.TreeDataProvider<ScriptItem> {
  constructor(private rootDir: string) {}
  private _onDidChangeTreeData = new vscode.EventEmitter<ScriptItem | undefined | null | void>()
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event
  refresh() { this._onDidChangeTreeData.fire() }
  getTreeItem(e: ScriptItem) { return e }
  async getChildren(element?: ScriptItem): Promise<ScriptItem[]> {
    // Handle MCP server root node
    if (element && (element as any).contextValue === 'andrea.mcp.servers.root') {
      const statuses = listServerStatuses()
      const config = readMcpConfig()
      const servers = statuses.map(s => {
        const serverConfig = config?.mcpServers?.[s.name]
        const serverUrl = serverConfig?.url || serverConfig?.command
        return new ServerItem(s.name, s.enabled, serverUrl)
      })
      return servers as unknown as ScriptItem[]
    }

    const dir = element ? element.fullPath : this.rootDir
    if (!fs.existsSync(dir)) return []
    const entries = fs.readdirSync(dir)
    const out: ScriptItem[] = []

    // Root node: add MCP servers section first, then add new script item
    if (!element) {
      out.push(new ServersRootItem(this.rootDir) as unknown as ScriptItem)
      out.push(new NewScriptItem(this.rootDir) as unknown as ScriptItem)
    }

    for (const n of entries) {
      const p = path.join(dir, n)
      const stat = fs.statSync(p)
      if (stat.isDirectory()) {
        out.push(new ScriptItem(p, n, vscode.TreeItemCollapsibleState.Collapsed))
      } else if (/\.(js|ts)$/i.test(n)) {
        out.push(new ScriptItem(p, n, vscode.TreeItemCollapsibleState.None))
      }
    }
    const getLabel = (x: ScriptItem) => typeof x.label === 'string' ? x.label : (x.label?.label || '')
    out.sort((a, b) => getLabel(a).localeCompare(getLabel(b)))
    return out
  }
}

export function registerScriptRunnerView(context: vscode.ExtensionContext) {
  const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper')
  const root = cfg.get<string>('scripts.root', 'novel-helper/scripts')
  const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || ''
  const abs = path.join(ws, root)
  if (!fs.existsSync(abs)) { try { fs.mkdirSync(abs, { recursive: true }) } catch {} }
  const provider = new ScriptTreeProvider(abs)
  const view = vscode.window.createTreeView('andrea.scriptsView', { treeDataProvider: provider, showCollapseAll: true })
  context.subscriptions.push(view)

  // Listen for MCP configuration changes and refresh tree view
  const configChangeEmitter = getConfigChangeEmitter()
  context.subscriptions.push(
    configChangeEmitter.event(() => {
      console.log('MCP config changed, refreshing tree view')
      provider.refresh()
    })
  )

  let t: NodeJS.Timeout | undefined
  const schedule = () => { if (t) clearTimeout(t); t = setTimeout(() => provider.refresh(), 200) }
  const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(abs, '**/*'))
  context.subscriptions.push(
    watcher.onDidCreate(schedule),
    watcher.onDidChange(schedule),
    watcher.onDidDelete(schedule),
    watcher
  )

  context.subscriptions.push(
    vscode.commands.registerCommand('andrea.scripts.refresh', () => provider.refresh()),
    vscode.commands.registerCommand('andrea.scripts.debugMcpServers', async () => {
      const statuses = listServerStatuses()
      const msg = statuses.length === 0
        ? 'No MCP server configuration found'
        : `Found ${statuses.length} servers:\n${statuses.map(s => `- ${s.name} (${s.enabled ? 'Enabled' : 'Disabled'})`).join('\n')}`
      vscode.window.showInformationMessage(msg, { modal: true })
      console.log('MCP Servers Debug:', statuses)
    }),
    vscode.commands.registerCommand('andrea.scripts.openFolder', async () => {
      try {
        await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(abs))
      } catch (e: any) {
        vscode.window.showErrorMessage('Failed to open script folder: ' + (e?.message || String(e)))
      }
    }),
    vscode.commands.registerCommand('andrea.scripts.openMcpConfig', async () => {
      await openMcpConfig()
    }),
    // removed: select default server – we rely on enabled set and default in config file
    vscode.commands.registerCommand('andrea.scripts.toggleMcpServers', async () => {
      const statuses = listServerStatuses()
      if (!statuses.length) { await openMcpConfig(); return }
      const items = statuses.map(s => ({ label: s.name, picked: s.enabled }))
      const selected = await vscode.window.showQuickPick(items, { title: 'Enable/Disable MCP Servers', canPickMany: true })
      if (!selected) return
      const enables: Record<string, boolean> = {}
      for (const s of statuses) enables[s.name] = !!selected.find(it => it.label === s.name)
      setServersEnabled(enables)
      vscode.window.showInformationMessage('MCP server enabled status updated')

      // Force refresh tree view to ensure latest server status is displayed
      provider.refresh()
    }),
    vscode.commands.registerCommand('andrea.scripts.toggleSingleServer', async (item: any) => {
      const name = item?.name
      if (!name) return
      const statuses = listServerStatuses()
      const current = statuses.find(s => s.name === name)
      if (!current) return
      const enables: Record<string, boolean> = {}
      for (const s of statuses) enables[s.name] = s.name === name ? !current.enabled : s.enabled
      setServersEnabled(enables)
      vscode.window.showInformationMessage(`${current.enabled ? 'Disabled' : 'Enabled'}: ${name}. Effective at next script run.`)
      provider.refresh()
    }),
    vscode.commands.registerCommand('andrea.scripts.open', async (item: ScriptItem) => { await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(item.fullPath)) }),
    vscode.commands.registerCommand('andrea.scripts.run', async (item: ScriptItem) => {
      const httpEnv = process.env.MCP_CHROME_HTTP_URL || process.env.MCP_HTTP_URL
      const enabledNames = getEnabledServerNames()
      if (httpEnv) {
        // Environment variable forces use of an HTTP endpoint
        try {
          const result = await runScriptWithContext(item.fullPath, {}, { client: { httpUrl: httpEnv }, label: 'env' })
          const out = getScriptOutputChannel()
          out.appendLine('[env] Result ' + item.fullPath)
          out.appendLine(typeof result === 'string' ? result : JSON.stringify(result))
          out.show(true)
        } catch (e: any) {
          const msg = e?.message || String(e)
          const chosen = await vscode.window.showErrorMessage('Script execution failed: ' + msg, 'Open MCP Config', 'Select MCP Server', 'View Output')
          if (chosen === 'Open MCP Config') await vscode.commands.executeCommand('andrea.scripts.openMcpConfig')
          else if (chosen === 'Select MCP Server') await vscode.commands.executeCommand('andrea.scripts.selectMcpServer')
          else if (chosen === 'View Output') getScriptOutputChannel().show(true)
        }
        return
      }
      const names = enabledNames
      const out = getScriptOutputChannel()

      if (names.length === 0) {
        // Run script directly when no MCP servers are enabled (not using MCP)
        try {
          const result = await runScriptWithContext(item.fullPath, {}, { client: {}, label: 'no-mcp' })
          out.appendLine(`[No MCP] Result ${item.fullPath}`)
          out.appendLine(typeof result === 'string' ? result : JSON.stringify(result))
        } catch (e: any) {
          out.appendLine(`[No MCP] Execution failed: ${e?.message || String(e)}`)
        }
      } else {
        // Run simultaneously when MCP servers are enabled (one instance per server)
        const runs = names.map(async name => {
          const clientOpts = getClientOptionsByName(name)
          try {
            const result = await runScriptWithContext(item.fullPath, {}, { client: clientOpts, label: name })
            out.appendLine(`[${name}] Result ${item.fullPath}`)
            out.appendLine(typeof result === 'string' ? result : JSON.stringify(result))
          } catch (e: any) {
            out.appendLine(`[${name}] Execution failed: ${e?.message || String(e)}`)
          }
        })
        await Promise.all(runs)
      }

      out.show(true)
    }),
    // removed: runWithServers – normal run already uses all enabled servers
    vscode.commands.registerCommand('andrea.scripts.newScript', async (node?: ScriptItem) => {
      const base = node && fs.existsSync(node.fullPath) && fs.statSync(node.fullPath).isDirectory() ? node.fullPath : abs
      const name = await vscode.window.showInputBox({ prompt: 'Enter script filename', value: 'new-script.js' })
      if (!name) return
      const full = path.join(base, name)
      if (fs.existsSync(full)) { vscode.window.showErrorMessage('File already exists'); return }
      fs.writeFileSync(full, 'export async function run(ctx, args) { return { ok: true, activeDoc: ctx.activeDoc } }')
      provider.refresh()
      const doc = await vscode.workspace.openTextDocument(full)
      await vscode.window.showTextDocument(doc)
    }),
    vscode.commands.registerCommand('andrea.scripts.deleteScript', async (item: ScriptItem) => {
      const p = item.fullPath
      const isDir = fs.statSync(p).isDirectory()
      const confirm = await vscode.window.showWarningMessage(`Are you sure you want to delete ${isDir ? 'folder' : 'file'} ${path.basename(p)}?`, { modal: true }, 'Confirm')
      if (confirm !== 'Confirm') return
      try { if (isDir) fs.rmSync(p, { recursive: true, force: true }); else fs.unlinkSync(p) } catch (e) { vscode.window.showErrorMessage('Deletion failed: ' + e); return }
      provider.refresh()
    }),
    vscode.commands.registerCommand('andrea.scripts.renameScript', async (item: ScriptItem) => {
      const old = path.basename(item.fullPath)
      const input = await vscode.window.showInputBox({ prompt: 'Rename script', value: old })
      if (!input || input === old) return
      const dest = path.join(path.dirname(item.fullPath), input)
      if (fs.existsSync(dest)) { vscode.window.showErrorMessage('Target already exists'); return }
      try { fs.renameSync(item.fullPath, dest) } catch (e) { vscode.window.showErrorMessage('Rename failed: ' + e); return }
      provider.refresh()
    })
  )
}
