/*
 * Markdown format comment storage
 * Implements storing comment content into md documents, with multiple entries stored under different H2 titles.
 */

import * as fs from 'fs';
import * as path from 'path';
import { CommentMessage } from './types';

// Comment entry in MD file
export interface MdCommentEntry {
  id: string;
  author: string;
  createdAt: number;
  content: string;
}

// Comment thread in MD file (contains multiple messages)
export interface MdCommentThread {
  threadId: string;
  messages: MdCommentEntry[];
}

// MD file parsing result
export interface MdParseResult {
  // Document preamble part (content before the first H2 title)
  preamble: string;
  // Individual comment threads, organized by H2 titles
  threads: MdCommentThread[];
  // Other unrecognized H2 title content (kept as is)
  otherSections: { title: string; content: string }[];
}

/**
 * MD Comment Storage
 * Responsible for parsing and writing md format comment files
 */
export class MdCommentStorage {

  /**
   * Parse md file content
   * @param content md file content
   * @returns parsing result
   */
  static parseMdContent(content: string): MdParseResult {
    const lines = content.split('\n');
    const result: MdParseResult = {
      preamble: '',
      threads: [],
      otherSections: []
    };

    let currentSection: 'preamble' | 'thread' | 'other' = 'preamble';
    let currentTitle = '';
    let currentContent: string[] = [];
    let currentThreadId = '';
    let currentThread: MdCommentThread | null = null;
    let currentMessageId = '';
    let currentMessageAuthor = '';
    let currentMessageCreatedAt = 0;
    let currentMessageContent: string[] = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      // Detect H2 title
      const h2Match = line.match(/^## (.+)$/);
      if (h2Match) {
        // Save previous message content
        if (currentSection === 'thread' && currentThread && currentMessageId) {
          currentThread.messages.push({
            id: currentMessageId,
            author: currentMessageAuthor,
            createdAt: currentMessageCreatedAt,
            content: currentMessageContent.join('\n').trim()
          });
        }

        // Save previous thread
        if (currentSection === 'thread' && currentThread) {
          result.threads.push(currentThread);
        }

        // Save previous content
        if (currentSection === 'preamble') {
          result.preamble = currentContent.join('\n').trim();
        }

        // Start new section
        currentTitle = h2Match[1];
        currentContent = [];

        // Check if it's a comment thread title format: "Comment Thread {threadId}" or use title directly as threadId
        const threadMatch = currentTitle.match(/^(?:注解线程|Comment Thread)\s+(.+)$/);
        if (threadMatch) {
          currentSection = 'thread';
          currentThreadId = threadMatch[1].trim();
        } else {
          // Treat any H2 title as a thread, use title as threadId
          currentSection = 'thread';
          currentThreadId = currentTitle;
        }

        currentThread = {
          threadId: currentThreadId,
          messages: []
        };
        currentMessageId = '';
        currentMessageAuthor = '';
        currentMessageCreatedAt = 0;
        currentMessageContent = [];
      } else {
        // Detect H3 title (inside a thread)
        const h3Match = line.match(/^### (.+)$/);
        if (h3Match && currentSection === 'thread' && currentThread) {
          // Save previous message
          if (currentMessageId) {
            currentThread.messages.push({
              id: currentMessageId,
              author: currentMessageAuthor,
              createdAt: currentMessageCreatedAt,
              content: currentMessageContent.join('\n').trim()
            });
          }

          // Start new message
          const messageTitle = h3Match[1];
          // Check message title format: "Message {id} - {author} ({timestamp})" or use title directly as messageId
          const messageMatch = messageTitle.match(/^(?:消息|Message) ([\w-]+) - (.+) \((\d+)\)$/);
          if (messageMatch) {
            currentMessageId = messageMatch[1];
            currentMessageAuthor = messageMatch[2];
            currentMessageCreatedAt = parseInt(messageMatch[3]);
          } else {
            // Use title as messageId, parse author and time from subsequent content
            currentMessageId = messageTitle;
            currentMessageAuthor = 'Unknown';
            currentMessageCreatedAt = Date.now();
          }
          currentMessageContent = [];
        } else {
          // Generic content line
          if (currentSection === 'thread' && currentMessageId) {
            // Check if it's an author or time info line
            const authorMatch = line.match(/^\*\*(?:作者|Author)\*\*:\s*(.+)$/);
            const timeMatch = line.match(/^\*\*(?:时间|Time)\*\*:\s*(.+)$/);

            if (authorMatch) {
               currentMessageAuthor = authorMatch[1].trim();
            } else if (timeMatch) {
              // Try to parse time format
              const timeStr = timeMatch[1];
              const timestamp = new Date(timeStr).getTime();
              if (!isNaN(timestamp)) {
                currentMessageCreatedAt = timestamp;
              }
            } else if (line.trim() !== '') {
              // Only add non-empty lines to content
              currentMessageContent.push(line);
            }
          } else {
            currentContent.push(line);
          }
        }
      }
    }

    // Handle final content
    if (currentSection === 'thread' && currentThread) {
      if (currentMessageId) {
        currentThread.messages.push({
          id: currentMessageId,
          author: currentMessageAuthor,
          createdAt: currentMessageCreatedAt,
          content: currentMessageContent.join('\n').trim()
        });
      }
      result.threads.push(currentThread);
    } else if (currentSection === 'preamble') {
      result.preamble = currentContent.join('\n').trim();
    }

    return result;
  }

  /**
   * Generate md file content
   * @param preamble preamble part
   * @param threads comment threads
   * @param otherSections other sections
   * @returns md file content
   */
  static generateMdContent(
    preamble: string,
    threads: MdCommentThread[],
    otherSections: { title: string; content: string }[] = []
  ): string {
    const parts: string[] = [];

    // Add preamble
    if (preamble.trim()) {
      parts.push(preamble.trim());
      parts.push(''); // Empty line separator
    }

    // Add comment threads
    for (const thread of threads) {
      // Check if threadId already contains "Comment Thread" or "注解线程" prefix to avoid duplication
      const threadTitle = (thread.threadId.startsWith('注解线程') || thread.threadId.startsWith('Comment Thread'))
        ? `## ${thread.threadId}`
        : `## Comment Thread ${thread.threadId}`;
      parts.push(threadTitle);
      parts.push('');

      // Add messages in thread
      for (const message of thread.messages) {
        const messageTitle = `### Message ${message.id} - ${message.author} (${message.createdAt})`;
        parts.push(messageTitle);
        parts.push('');
        if (message.content.trim()) {
          parts.push(message.content.trim());
          parts.push('');
        }
      }
    }

    // Add other sections
    for (const section of otherSections) {
      parts.push(`## ${section.title}`);
      parts.push('');
      if (section.content.trim()) {
        parts.push(section.content.trim());
        parts.push('');
      }
    }

    return parts.join('\n');
  }

  /**
   * Read and parse md content from file
   * @param filePath md file path
   * @returns parsing result, empty result if file doesn't exist
   */
  static readMdFile(filePath: string): MdParseResult {
    if (!fs.existsSync(filePath)) {
      return {
        preamble: '',
        threads: [],
        otherSections: []
      };
    }

    try {
      const content = fs.readFileSync(filePath, 'utf8');
      return this.parseMdContent(content);
    } catch (error) {
      console.error('Failed to read md file:', error);
      return {
        preamble: '',
        threads: [],
        otherSections: []
      };
    }
  }

  /**
   * Write to md file
   * @param filePath md file path
   * @param preamble preamble part
   * @param threads comment threads
   * @param otherSections other sections
   */
  static writeMdFile(
    filePath: string,
    preamble: string,
    threads: MdCommentThread[],
    otherSections: { title: string; content: string }[] = []
  ): void {
    try {
      // Ensure directory exists
      const dir = path.dirname(filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }

      const content = this.generateMdContent(preamble, threads, otherSections);
      fs.writeFileSync(filePath, content, 'utf8');
    } catch (error) {
      console.error('Failed to write md file:', error);
      throw error;
    }
  }

  /**
   * Add or update message in a comment thread
   * @param filePath md file path
   * @param threadId thread ID
   * @param message message to add or update
   */
  static addOrUpdateMessage(filePath: string, threadId: string, message: MdCommentEntry): void {
    const parsed = this.readMdFile(filePath);

    // If it's a new file and has no preamble, set default H1 title
    if (!parsed.preamble.trim() && parsed.threads.length === 0) {
      parsed.preamble = '# Comments';
    }

    // Find or create thread
    let thread = parsed.threads.find(t => t.threadId === threadId);
    if (!thread) {
      thread = {
        threadId: threadId,
        messages: []
      };
      parsed.threads.push(thread);
    }

    // Check if message with same ID already exists
    const existingIndex = thread.messages.findIndex(m => m.id === message.id);

      // Update existing message
      thread.messages[existingIndex] = message;
    } else {
      // Add new message
      thread.messages.push(message);
    }

    // Write back to file
    this.writeMdFile(filePath, parsed.preamble, parsed.threads, parsed.otherSections);
  }

  /**
   * Delete comment message
   * @param filePath md file path
   * @param threadId thread ID
   * @param messageId ID of the message to delete
   */
  static removeMessage(filePath: string, threadId: string, messageId: string): void {
    const parsed = this.readMdFile(filePath);

    // Find thread
    const thread = parsed.threads.find(t => t.threadId === threadId);
    if (thread) {
      // Delete message with specified ID
      thread.messages = thread.messages.filter(m => m.id !== messageId);
    }

    this.writeMdFile(filePath, parsed.preamble, parsed.threads, parsed.otherSections);
  }

  /**
   * Delete specific thread
   * @param filePath md file path
   * @param threadId thread ID
   */
  static removeThread(filePath: string, threadId: string): void {
    const parsed = this.readMdFile(filePath);

    // Delete specified thread
    parsed.threads = parsed.threads.filter(t => t.threadId !== threadId);

    this.writeMdFile(filePath, parsed.preamble, parsed.threads, parsed.otherSections);
  }

  /**
   * Convert from CommentMessage array to MdCommentThread
   * @param threadId thread ID
   * @param messages CommentMessage array
   * @returns MdCommentThread
   */
  static fromCommentMessages(threadId: string, messages: CommentMessage[]): MdCommentThread {
    return {
      threadId: threadId,
      messages: messages.map(msg => ({
        id: msg.id,
        author: msg.author,
        createdAt: msg.createdAt,
        content: msg.body
      }))
    };
  }

  /**
   * Convert from MdCommentThread to CommentMessage array
   * @param thread MdCommentThread
   * @returns CommentMessage array
   */
  static toCommentMessages(thread: MdCommentThread): CommentMessage[] {
    return thread.messages.map(message => ({
      id: message.id,
      author: message.author,
      body: message.content,
      createdAt: message.createdAt
    }));
  }

  /**
   * Add or update entire thread
   * @param filePath md file path
   * @param thread thread to add or update
   */
  static addOrUpdateThread(filePath: string, thread: MdCommentThread): void {
    const parsed = this.readMdFile(filePath);

    // Check if thread with same threadId already exists
    const existingIndex = parsed.threads.findIndex(t => t.threadId === thread.threadId);

    if (existingIndex >= 0) {
      // Update existing thread
      parsed.threads[existingIndex] = thread;
    } else {
      // Add new thread
      parsed.threads.push(thread);
    }

    // Write back to file
    this.writeMdFile(filePath, parsed.preamble, parsed.threads, parsed.otherSections);
  }
}
