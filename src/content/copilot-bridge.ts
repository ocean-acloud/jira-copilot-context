import { cleanCopilotResponseText } from '../shared/context-formatter';
import type {
  BackgroundToCopilotMessage,
  ContextFileAttachment,
  CopilotPingResponse,
  CopilotPollResponse,
  CopilotSubmitResponse,
  TicketImagePayload,
} from '../shared/types';

const COPILOT_BRIDGE_FLAG = '__jiraCopilotM365BridgeInstalled';

interface CopilotWindow extends Window {
  [COPILOT_BRIDGE_FLAG]?: boolean;
}

const INPUT_SELECTORS = [
  '#m365-chat-editor-target-element',
  '[aria-label*="Message Copilot" i]',
  '[placeholder*="Message Copilot" i]',
  '[data-placeholder*="Message Copilot" i]',
  '[role="textbox"][contenteditable]',
  '[role="combobox"][contenteditable]',
  '[contenteditable="true"][role="textbox"]',
  '[contenteditable="plaintext-only"]',
  'textarea[placeholder*="Message" i]',
  'textarea[placeholder*="Ask" i]',
  'textarea[aria-label*="Message" i]',
  'textarea[aria-label*="Ask" i]',
  'div[contenteditable="true"][aria-label*="Message" i]',
  'div[contenteditable="true"][aria-label*="Ask" i]',
  'div[contenteditable="true"]',
  'textarea',
];

const SEND_BUTTON_SELECTORS = [
  'button[aria-label*="Send" i]:not([disabled])',
  'button[data-testid*="send" i]:not([disabled])',
  'button[title*="Send" i]:not([disabled])',
  'button[type="submit"]:not([disabled])',
];

const STOP_BUTTON_SELECTORS = [
  'button[aria-label*="Stop responding" i]',
  'button[aria-label*="Stop generating" i]',
  'button[aria-label*="Stop answer" i]',
  'button[title*="Stop responding" i]',
  'button[title*="Stop generating" i]',
  'button[data-testid*="stop" i]',
  'button[aria-label*="Stop" i]',
  'button[title*="Stop" i]',
];

const ASSISTANT_MESSAGE_SELECTORS = [
  '[data-testid*="copilot-message" i]',
  '.fai-CopilotMessage',
  '[data-testid*="bot-message" i]',
  '[data-testid*="markdown" i]',
  '[data-testid*="response" i]',
  '[data-author="bot"]',
  '[data-message-author-role="assistant"]',
  '[aria-label*="Copilot" i][role="article"]',
  'cib-message[source="bot"]',
  '.ac-container',
  '[role="article"]',
];

function isElementVisible(el: Element): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if ((el as HTMLButtonElement).disabled) return false;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

let activeAbortController: AbortController | null = null;
let activeJobId: string | null = null;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function collectRoots(root: ParentNode = document): ParentNode[] {
  const roots: ParentNode[] = [root];
  const seen = new Set<ParentNode>([root]);
  const queue: ParentNode[] = [root];

  while (queue.length > 0) {
    const current = queue.shift()!;
    let elements: NodeListOf<Element>;
    try {
      elements = current.querySelectorAll('*');
    } catch {
      continue;
    }
    for (const el of elements) {
      if (el.shadowRoot && !seen.has(el.shadowRoot)) {
        seen.add(el.shadowRoot);
        roots.push(el.shadowRoot);
        queue.push(el.shadowRoot);
      }
      if (el instanceof HTMLIFrameElement) {
        try {
          const doc = el.contentDocument;
          if (doc && !seen.has(doc)) {
            seen.add(doc);
            roots.push(doc);
            queue.push(doc);
          }
        } catch {
          // Cross-origin iframe — safely skip
        }
      }
    }
  }
  return roots;
}

function querySelectorAllDeep(selectors: string[]): Element[] {
  const roots = collectRoots(document);
  const found: Element[] = [];
  const seen = new Set<Element>();

  for (const selector of selectors) {
    for (const root of roots) {
      let matches: NodeListOf<Element>;
      try {
        matches = root.querySelectorAll(selector);
      } catch {
        continue;
      }
      for (const el of matches) {
        if (!seen.has(el)) {
          seen.add(el);
          found.push(el);
        }
      }
    }
    if (found.length > 0) return found;
  }
  return found;
}

function querySelectorDeep(selectors: string[]): Element | null {
  const list = querySelectorAllDeep(selectors);
  return list.length > 0 ? list[0] : null;
}

function isLoginPage(): boolean {
  const host = window.location.hostname.toLowerCase();
  if (
    host.includes('login.microsoftonline.com') ||
    host.includes('login.live.com') ||
    host.includes('login.microsoft.com')
  ) {
    return true;
  }
  const composer = querySelectorDeep(INPUT_SELECTORS);
  if (composer) {
    return false;
  }
  const pwInput = querySelectorDeep(['input[type="password"]']);
  if (pwInput instanceof HTMLElement) {
    const style = window.getComputedStyle(pwInput);
    if (style.display !== 'none' && style.visibility !== 'hidden') {
      return true;
    }
  }
  return false;
}

async function waitForComposer(signal: AbortSignal, timeoutMs = 20_000): Promise<HTMLElement> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    if (isLoginPage()) {
      throw new Error('LOGIN_REQUIRED');
    }
    const el = querySelectorDeep(INPUT_SELECTORS);
    if (el instanceof HTMLElement) {
      return el;
    }
    await sleep(400, signal);
  }
  throw new Error('Could not find the Microsoft 365 Copilot chat input on the page.');
}

function dataUrlToFile(img: TicketImagePayload): File {
  const parts = img.dataUrl.split(',');
  const header = parts[0] ?? '';
  const base64 = parts[1] ?? '';
  const mimeMatch = header.match(/data:([^;]+)/);
  const mime = mimeMatch ? mimeMatch[1] : img.mimeType || 'image/png';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: mime });
  return new File([blob], img.filename || 'ticket-image.png', { type: mime });
}

function isUploadingInProgress(): boolean {
  const indicators = querySelectorAllDeep([
    '[role="progressbar"]',
    '[aria-label*="Uploading" i]',
    '[data-testid*="upload-progress" i]',
    '.fui-Spinner',
  ]);
  return indicators.some((el) => {
    const htmlEl = el as HTMLElement;
    const style = window.getComputedStyle(htmlEl);
    return style.display !== 'none' && style.visibility !== 'hidden';
  });
}

function contextFileToFile(attachment: ContextFileAttachment): File {
  return new File([attachment.content], attachment.filename || 'jira-context.txt', {
    type: attachment.mimeType || 'text/plain',
  });
}

function inputAcceptsGeneralFiles(input: HTMLInputElement): boolean {
  const accept = (input.getAttribute('accept') || '').trim().toLowerCase();
  if (!accept) return true;
  return (
    accept.includes('*/*') ||
    accept.includes('.txt') ||
    accept.includes('.md') ||
    accept.includes('text/')
  );
}

function attachFilesToInput(files: File[], input: HTMLInputElement): boolean {
  if (files.length === 0) return false;
  try {
    const dt = new DataTransfer();
    for (const file of files) {
      dt.items.add(file);
    }
    input.files = dt.files;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  } catch {
    return false;
  }
}

async function attachFilesViaPasteOrDrop(
  files: File[],
  composer: HTMLElement,
  signal: AbortSignal
): Promise<number> {
  if (files.length === 0) return 0;
  let attached = 0;
  composer.focus();
  const batchSize = 3;

  for (let i = 0; i < files.length; i += batchSize) {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    const batch = files.slice(i, i + batchSize);
    try {
      const dt = new DataTransfer();
      for (const file of batch) {
        dt.items.add(file);
      }
      composer.dispatchEvent(
        new ClipboardEvent('paste', {
          clipboardData: dt,
          bubbles: true,
          cancelable: true,
        })
      );
      attached += batch.length;
    } catch {
      try {
        const dt = new DataTransfer();
        for (const file of batch) {
          dt.items.add(file);
        }
        composer.dispatchEvent(
          new DragEvent('dragenter', { dataTransfer: dt, bubbles: true, cancelable: true })
        );
        composer.dispatchEvent(
          new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true })
        );
        composer.dispatchEvent(
          new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })
        );
        attached += batch.length;
      } catch {
        // ignore
      }
    }
    await sleep(350, signal);
  }

  return attached;
}

function makeUniqueFilename(name: string, suffix: string): string {
  const dot = name.lastIndexOf('.');
  if (dot > 0 && dot < name.length - 1) {
    return `${name.slice(0, dot)}-${suffix}${name.slice(dot)}`;
  }
  return `${name}-${suffix}`;
}

function dismissFileConflictDialogIfPresent(): boolean {
  const applyBtns = querySelectorAllDeepUnion([
    'button[data-telemetry-id="FileConflictDialog.Apply"]',
  ]).filter((el): el is HTMLElement => el instanceof HTMLElement && isElementVisible(el));
  if (applyBtns.length === 0) return false;

  const applyBtn = applyBtns[0];
  const dialog = applyBtn.closest('[role="dialog"]') ?? document.body;

  const replaceRadio = dialog.querySelector(
    'input[type="radio"][value="replace"]'
  ) as HTMLInputElement | null;
  if (replaceRadio && !replaceRadio.checked) {
    triggerButtonClick(replaceRadio);
  }

  const alwaysCheckbox = dialog.querySelector(
    'input[data-telemetry-id="FileConflictDialog.AlwaysDoThis"]'
  ) as HTMLInputElement | null;
  if (alwaysCheckbox && !alwaysCheckbox.checked) {
    triggerButtonClick(alwaysCheckbox);
  }

  triggerButtonClick(applyBtn);
  return true;
}

async function attachAllFiles(
  images: TicketImagePayload[],
  contextFile: ContextFileAttachment | undefined,
  composer: HTMLElement,
  signal: AbortSignal
): Promise<{ imagesAttached: number; contextFileAttached: boolean }> {
  const batchTag = Date.now().toString(36).slice(-4);
  const imageFiles = images.map((img, idx) =>
    dataUrlToFile({
      ...img,
      filename: makeUniqueFilename(img.filename, `${batchTag}-${idx}`),
    })
  );
  const ctxFileObj = contextFile ? contextFileToFile(contextFile) : null;

  if (imageFiles.length === 0 && !ctxFileObj) {
    return { imagesAttached: 0, contextFileAttached: false };
  }

  const allFileInputs = querySelectorAllDeep([
    'input[type="file"]',
  ]) as HTMLInputElement[];
  const generalInput = allFileInputs.find(inputAcceptsGeneralFiles) ?? null;
  const imageInput =
    allFileInputs.find((i) => (i.getAttribute('accept') || '').toLowerCase().includes('image')) ??
    generalInput;

  let imagesAttached = 0;
  let contextFileAttached = false;

  // Prefer attaching all files together into a single general input so we never overwrite input.files
  if (generalInput && ctxFileObj && (imageFiles.length === 0 || generalInput === imageInput)) {
    const combined = [...imageFiles, ctxFileObj];
    if (attachFilesToInput(combined, generalInput)) {
      imagesAttached = imageFiles.length;
      contextFileAttached = true;
    }
  } else {
    if (imageFiles.length > 0 && imageInput) {
      if (attachFilesToInput(imageFiles, imageInput)) {
        imagesAttached = imageFiles.length;
      }
    }
    if (ctxFileObj && generalInput && generalInput !== imageInput) {
      contextFileAttached = attachFilesToInput([ctxFileObj], generalInput);
    }
  }

  // Fallback to paste / drag-and-drop for any files not attached via <input type="file">
  if (imageFiles.length > 0 && imagesAttached === 0) {
    imagesAttached = await attachFilesViaPasteOrDrop(imageFiles, composer, signal);
  }
  if (ctxFileObj && !contextFileAttached) {
    const count = await attachFilesViaPasteOrDrop([ctxFileObj], composer, signal);
    contextFileAttached = count > 0;
  }

  // Wait for uploads to register and settle
  const settleDeadline = Date.now() + 18_000;
  await sleep(900, signal);
  while (Date.now() < settleDeadline) {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    if (dismissFileConflictDialogIfPresent()) {
      await sleep(350, signal);
      continue;
    }
    if (!isUploadingInProgress()) {
      break;
    }
    await sleep(450, signal);
  }

  return { imagesAttached, contextFileAttached };
}

function insertPromptText(composer: HTMLElement, text: string): void {
  composer.focus();

  if (composer instanceof HTMLTextAreaElement || composer instanceof HTMLInputElement) {
    const proto =
      composer instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) {
      setter.call(composer, text);
    } else {
      composer.value = text;
    }
    composer.dispatchEvent(new InputEvent('input', { bubbles: true, data: text }));
    composer.dispatchEvent(new Event('change', { bubbles: true }));
    return;
  }

  // Contenteditable / Lexical / ProseMirror / Fluent editor
  // Clear existing text first
  const selectAll = () => {
    const selection = window.getSelection();
    if (selection) {
      const range = document.createRange();
      range.selectNodeContents(composer);
      selection.removeAllRanges();
      selection.addRange(range);
    }
  };

  // Strategy 1: Synthetic paste event (Lexical / Fluent handles paste cleanly even in background tabs)
  try {
    selectAll();
    const dt = new DataTransfer();
    dt.setData('text/plain', text);
    const pasteEvent = new ClipboardEvent('paste', {
      clipboardData: dt,
      bubbles: true,
      cancelable: true,
    });
    composer.dispatchEvent(pasteEvent);
  } catch {
    // Fall through to execCommand
  }

  // Strategy 2: execCommand('insertText') if paste didn't populate the editor
  if ((composer.innerText || composer.textContent || '').trim().length === 0) {
    try {
      selectAll();
      document.execCommand('insertText', false, text);
    } catch {
      // Fall through to direct mutation
    }
  }

  // Strategy 3: beforeinput + direct textContent + input/change events
  if ((composer.innerText || composer.textContent || '').trim().length === 0) {
    try {
      composer.dispatchEvent(
        new InputEvent('beforeinput', {
          bubbles: true,
          cancelable: true,
          inputType: 'insertText',
          data: text,
        })
      );
    } catch {
      // ignore
    }
    composer.textContent = text;
  }

  composer.dispatchEvent(
    new InputEvent('input', {
      bubbles: true,
      cancelable: true,
      inputType: 'insertText',
      data: text,
    })
  );
  composer.dispatchEvent(new Event('change', { bubbles: true }));
}

function dispatchEnter(composer: HTMLElement): void {
  composer.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true,
    })
  );
}

function tableToMarkdown(table: HTMLTableElement): string {
  const rows = Array.from(table.querySelectorAll('tr'));
  if (rows.length === 0) return '';
  const matrix = rows.map((tr) =>
    Array.from(tr.querySelectorAll('th, td')).map((cell) =>
      (cell.textContent ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim()
    )
  );
  const colCount = Math.max(...matrix.map((r) => r.length), 0);
  if (colCount === 0) return '';
  const normalize = (r: string[]) => {
    const copy = [...r];
    while (copy.length < colCount) copy.push('');
    return `| ${copy.join(' | ')} |`;
  };
  const header = normalize(matrix[0]);
  const sep = `| ${Array(colCount).fill('---').join(' | ')} |`;
  const body = matrix.slice(1).map(normalize);
  return `\n${[header, sep, ...body].join('\n')}\n\n`;
}

function nodeToMarkdown(node: Node, isRoot = false): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.nodeValue ?? '';
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return '';

  const el = node as HTMLElement;
  const tag = el.tagName.toLowerCase();

  if (tag === 'script' || tag === 'style' || tag === 'svg' || tag === 'button') {
    return '';
  }

  // Skip visually hidden / screen-reader-only helper nodes (e.g. "Copilot said:"),
  // but never skip the message root or any container holding rich Markdown elements.
  // Do NOT skip role="status": Work IQ wraps the live streamed message body inside it.
  const hasRichContent = Boolean(
    el.querySelector('h1,h2,h3,h4,h5,h6,p,ul,ol,pre,table')
  );
  if (!isRoot && !hasRichContent && el.getAttribute('aria-hidden') === 'true') {
    return '';
  }
  const className = typeof el.className === 'string' ? el.className.toLowerCase() : '';
  if (
    !isRoot &&
    !hasRichContent &&
    (className.includes('sr-only') ||
      className.includes('visually-hidden') ||
      className.includes('screenreader'))
  ) {
    return '';
  }

  // Skip heading nodes that only say "Copilot said:"
  if (/^h[1-6]$/.test(tag) && /^copilot\s+said:?$/i.test((el.textContent ?? '').trim())) {
    return '';
  }

  if (tag === 'table') {
    return tableToMarkdown(el as HTMLTableElement);
  }

  if (tag === 'pre') {
    const codeEl = el.querySelector('code');
    const langMatch = codeEl?.className.match(/language-([\w-]+)/);
    const lang = langMatch ? langMatch[1] : '';
    const codeText = (codeEl ?? el).textContent ?? '';
    return `\n\`\`\`${lang}\n${codeText.replace(/\n$/, '')}\n\`\`\`\n\n`;
  }

  if (tag === 'br') return '\n';
  if (tag === 'hr') return '\n---\n\n';

  const children = el.shadowRoot
    ? Array.from(el.shadowRoot.childNodes)
    : Array.from(el.childNodes);
  const inner = children.map((child) => nodeToMarkdown(child)).join('');

  // Support ARIA headings (e.g. Fluent UI / Work IQ heading divs)
  if (!/^h[1-6]$/.test(tag) && el.getAttribute('role') === 'heading') {
    const rawLevel = Number.parseInt(el.getAttribute('aria-level') ?? '', 10);
    const level = Number.isFinite(rawLevel) ? Math.min(6, Math.max(1, rawLevel)) : 3;
    const trimmed = inner.trim();
    return trimmed ? `\n${'#'.repeat(level)} ${trimmed}\n\n` : '';
  }

  switch (tag) {
    case 'h1':
      return `\n# ${inner.trim()}\n\n`;
    case 'h2':
      return `\n## ${inner.trim()}\n\n`;
    case 'h3':
      return `\n### ${inner.trim()}\n\n`;
    case 'h4':
      return `\n#### ${inner.trim()}\n\n`;
    case 'h5':
      return `\n##### ${inner.trim()}\n\n`;
    case 'h6':
      return `\n###### ${inner.trim()}\n\n`;
    case 'strong':
    case 'b': {
      const trimmedInner = inner.trim();
      if (!trimmedInner) return inner;
      if (
        el.closest('h1,h2,h3,h4,h5,h6,[role="heading"]') ||
        el.parentElement?.closest('strong,b')
      ) {
        return inner;
      }
      if (/^\*\*[\s\S]*\*\*$/.test(trimmedInner)) {
        return inner;
      }
      return `**${inner}**`;
    }
    case 'em':
    case 'i':
      return inner.trim() ? `*${inner}*` : inner;
    case 'code':
      return inner ? `\`${inner}\`` : '';
    case 'a': {
      const href = el.getAttribute('href');
      if (href && /^https?:\/\//i.test(href) && inner.trim()) {
        return `[${inner.trim()}](${href})`;
      }
      return inner;
    }
    case 'blockquote':
      return `\n${inner
        .trim()
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n')}\n\n`;
    case 'ul':
    case 'ol': {
      const items = Array.from(el.children).filter(
        (c) => c.tagName.toLowerCase() === 'li'
      );
      const rendered = items
        .map((li, idx) => {
          const text = nodeToMarkdown(li).trim().replace(/\n+/g, '\n  ');
          const prefix = tag === 'ol' ? `${idx + 1}. ` : '- ';
          return `${prefix}${text}`;
        })
        .join('\n');
      return `\n${rendered}\n\n`;
    }
    case 'p':
      return inner.trim() ? `${inner.trim()}\n\n` : '';
    case 'div':
      return inner;
    default:
      return inner;
  }
}

function domToMarkdown(root: Element): string {
  const md = nodeToMarkdown(root, true)
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const raw = md || ((root as HTMLElement).innerText || root.textContent || '').trim();
  return cleanCopilotResponseText(raw);
}

function isUserMessageNode(node: Element): boolean {
  const author = (node.getAttribute('data-author') || node.getAttribute('data-message-author-role') || '').toLowerCase();
  if (author === 'user') return true;
  const testId = (node.getAttribute('data-testid') || '').toLowerCase();
  if (testId.includes('user')) return true;
  const aria = (node.getAttribute('aria-label') || '').toLowerCase();
  if (aria.includes('you said') || aria.startsWith('user')) return true;
  return false;
}

function normalizeCompare(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

function readAssistantMessagesWithMeta(submittedPrompt?: string): {
  texts: string[];
  matchedSelector: string | null;
  latestNode: Element | null;
} {
  const roots = collectRoots(document);
  const normPrompt = submittedPrompt ? normalizeCompare(submittedPrompt) : '';
  let matchedSelector: string | null = null;
  let nodes: Element[] = [];

  for (const selector of ASSISTANT_MESSAGE_SELECTORS) {
    const found: Element[] = [];
    const seen = new Set<Element>();
    for (const root of roots) {
      let matches: NodeListOf<Element>;
      try {
        matches = root.querySelectorAll(selector);
      } catch {
        continue;
      }
      for (const el of matches) {
        if (!seen.has(el)) {
          seen.add(el);
          found.push(el);
        }
      }
    }
    if (found.length > 0) {
      matchedSelector = selector;
      nodes = found;
      break;
    }
  }

  // Exclude user messages first, then drop nested descendant matches so selectors like
  // [data-testid*="copilot-message" i] return 1 rich outer element per turn instead of duplicates.
  const candidateNodes = nodes.filter((el) => !isUserMessageNode(el));
  const topLevelNodes = candidateNodes.filter(
    (el) => !candidateNodes.some((other) => other !== el && other.contains(el))
  );

  const texts: string[] = [];
  let latestNode: Element | null = null;
  for (const node of topLevelNodes) {
    const trimmed = domToMarkdown(node);
    if (!trimmed) continue;
    if (normPrompt && normalizeCompare(trimmed) === normPrompt) continue;
    texts.push(trimmed);
    latestNode = node;
  }
  return { texts, matchedSelector, latestNode };
}

function readAssistantMessages(submittedPrompt?: string): string[] {
  return readAssistantMessagesWithMeta(submittedPrompt).texts;
}

function describeElement(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const aria = el.getAttribute('aria-label') || '';
  const title = el.getAttribute('title') || '';
  const testId = el.getAttribute('data-testid') || '';
  const cls = typeof (el as HTMLElement).className === 'string'
    ? (el as HTMLElement).className.slice(0, 40)
    : '';
  const parts = [
    tag,
    aria ? `aria="${aria.slice(0, 40)}"` : '',
    title ? `title="${title.slice(0, 40)}"` : '',
    testId ? `testid="${testId.slice(0, 40)}"` : '',
    !aria && !title && !testId && cls ? `cls="${cls}"` : '',
  ].filter(Boolean);
  return parts.join(' ');
}

function collectVisibleButtonLabels(): string[] {
  const btns = querySelectorAllDeep(['button']);
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const btn of btns) {
    if (!isElementVisible(btn)) continue;
    const aria = (btn.getAttribute('aria-label') || '').trim();
    const title = (btn.getAttribute('title') || '').trim();
    const testId = (btn.getAttribute('data-testid') || '').trim();
    const txt = ((btn as HTMLElement).textContent || '').replace(/\s+/g, ' ').trim().slice(0, 24);
    const label = [aria, title, testId ? `#${testId}` : '', !aria && !title ? txt : '']
      .filter(Boolean)
      .join('|');
    if (!label || seen.has(label)) continue;
    seen.add(label);
    labels.push(label);
    if (labels.length >= 30) break;
  }
  return labels;
}

function getStreamingDebug(): { streaming: boolean; matchedStopMeta: string | null } {
  const candidates = querySelectorAllDeep(STOP_BUTTON_SELECTORS);
  for (const el of candidates) {
    if (!isElementVisible(el)) continue;
    const meta = [
      el.getAttribute('aria-label') || '',
      el.getAttribute('title') || '',
      el.textContent || '',
    ]
      .join(' ')
      .toLowerCase();
    // Explicitly ignore mic/voice/dictation buttons that happen to contain "stop"
    if (/dictat|voice|mic|audio|record/.test(meta)) continue;
    if (/stop\s+(responding|generating|answer)/.test(meta) || /\bstop\b/.test(meta)) {
      return { streaming: true, matchedStopMeta: `stopBtn: ${describeElement(el)}` };
    }
  }

  // Also treat visible thinking/progress indicators as streaming — EXCEPT Work IQ's
  // persistent `<div data-testid="loading-message">` wrapper which stays mounted after completion.
  return { streaming: false, matchedStopMeta: null };
}

const NEW_CHAT_SELECTORS = [
  'button[aria-label*="New chat" i]',
  'a[aria-label*="New chat" i]',
  'button[title*="New chat" i]',
  '[data-testid*="new-chat" i]',
  'button[aria-label="New" i]',
];

function findNewChatButton(): HTMLElement | null {
  const direct = querySelectorDeep(NEW_CHAT_SELECTORS);
  if (direct instanceof HTMLElement) return direct;

  // Fallback for Work IQ / M365 Copilot "+ New" button identified by text
  const candidates = querySelectorAllDeep(['button', 'a[role="button"]']);
  for (const el of candidates) {
    if (!(el instanceof HTMLElement)) continue;
    const text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
    if (/^(?:\+\s*)?New(?:\s+chat)?$/i.test(text)) {
      const style = window.getComputedStyle(el);
      if (style.display !== 'none' && style.visibility !== 'hidden') {
        return el;
      }
    }
  }
  return null;
}

async function startNewChat(signal?: AbortSignal): Promise<boolean> {
  const btn = findNewChatButton();
  if (!btn) return false;
  btn.click();
  await sleep(650, signal);
  return true;
}

const DELETE_CHAT_MENU_SELECTORS = [
  'button[aria-label="More actions" i]',
  'button[title="More actions" i]',
  'button[data-testid*="more-actions" i]',
  'button[aria-label*="Chat options" i]',
  'button[aria-label*="Conversation options" i]',
];

function findHeaderMoreActionsButton(): HTMLElement | null {
  const candidates = querySelectorAllDeep(DELETE_CHAT_MENU_SELECTORS).filter(
    (el): el is HTMLElement => el instanceof HTMLElement && isElementVisible(el)
  );
  if (candidates.length === 0) return null;

  // Prefer the header menu button (top of viewport) over message-level overflow buttons
  const headerCandidates = candidates.filter((el) => el.getBoundingClientRect().top < 140);
  if (headerCandidates.length > 0) {
    headerCandidates.sort(
      (a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right
    );
    return headerCandidates[0];
  }
  return candidates[0];
}

function getButtonMatchText(el: Element): string {
  const aria = (el.getAttribute('aria-label') || '').trim();
  const text = ((el as HTMLElement).innerText || el.textContent || '')
    .replace(/\s+/g, ' ')
    .trim();
  return aria || text;
}

function querySelectorAllDeepUnion(selectors: string[]): Element[] {
  const roots = collectRoots(document);
  const found: Element[] = [];
  const seen = new Set<Element>();

  for (const selector of selectors) {
    for (const root of roots) {
      let matches: NodeListOf<Element>;
      try {
        matches = root.querySelectorAll(selector);
      } catch {
        continue;
      }
      for (const el of matches) {
        if (!seen.has(el)) {
          seen.add(el);
          found.push(el);
        }
      }
    }
  }
  return found;
}

function triggerButtonClick(el: HTMLElement): void {
  try {
    el.focus();
  } catch {
    // ignore
  }
  try {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
  } catch {
    // PointerEvent may not be available in some contexts
  }
  el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
  el.click();
}

function dispatchEscapeKey(): void {
  document.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'Escape',
      code: 'Escape',
      keyCode: 27,
      which: 27,
      bubbles: true,
      cancelable: true,
    })
  );
}

function findDeleteMenuItem(): {
  deleteItem: HTMLElement | null;
  foundMenuItems: string[];
} {
  const menuItems = querySelectorAllDeepUnion([
    '[role="menu"] [role="menuitem"]',
    '[role="menu"] button',
    '[role="menu"] [role="option"]',
    '[role="menuitem"]',
  ]).filter((el): el is HTMLElement => el instanceof HTMLElement && isElementVisible(el));

  const foundMenuItems: string[] = [];
  let deleteItem: HTMLElement | null = null;

  for (const el of menuItems) {
    const label = getButtonMatchText(el);
    if (label && foundMenuItems.length < 15) {
      foundMenuItems.push(label.slice(0, 48));
    }
    if (!deleteItem && /\bdelete\b/i.test(label) && !/\b(cancel|undelete)\b/i.test(label)) {
      deleteItem = el;
    }
  }

  return { deleteItem, foundMenuItems };
}

function findConfirmDeleteButton(): HTMLElement | null {
  const candidates = querySelectorAllDeepUnion([
    '[role="alertdialog"] button.fx-DestructiveButton',
    '[role="alertdialog"] button[data-appearance="primary"]',
    '[role="alertdialog"] button',
    '[role="dialog"] button',
  ]);

  for (const el of candidates) {
    if (!(el instanceof HTMLElement)) continue;
    if ((el as HTMLButtonElement).disabled) continue;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    const text = getButtonMatchText(el);
    const isDestructive =
      el.classList.contains('fx-DestructiveButton') &&
      el.closest('[role="alertdialog"]') !== null;
    if (isDestructive || /^(?:delete|confirm|yes(?:,\s*delete)?)$/i.test(text)) {
      return el;
    }
  }
  return null;
}

function hasOpenConfirmDialog(): boolean {
  const dialogs = querySelectorAllDeepUnion(['[role="alertdialog"]', '[role="dialog"]']);
  return dialogs.some((el) => {
    if (!(el instanceof HTMLElement)) return false;
    const style = window.getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden';
  });
}

function confirmDeleteDialog(
  signal?: AbortSignal,
  timeoutMs = 4500
): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    let observer: MutationObserver | null = null;
    let intervalId: ReturnType<typeof setInterval> | null = null;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      observer?.disconnect();
      observer = null;
      if (intervalId !== null) {
        clearInterval(intervalId);
        intervalId = null;
      }
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      signal?.removeEventListener('abort', onAbort);
    };

    const finish = (confirmed: boolean) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(confirmed);
    };

    const tryConfirm = () => {
      const btn = findConfirmDeleteButton();
      if (btn) {
        triggerButtonClick(btn);
        finish(true);
      }
    };

    const onAbort = () => finish(false);

    if (signal?.aborted) {
      finish(false);
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });

    // Check immediately in case dialog is already mounted
    tryConfirm();
    if (settled) return;

    // MutationObserver fires unthrottled in inactive background tabs the moment
    // Fluent UI mounts role="alertdialog".
    observer = new MutationObserver(() => {
      tryConfirm();
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });

    intervalId = setInterval(() => {
      tryConfirm();
    }, 250);

    timeoutId = setTimeout(() => {
      finish(false);
    }, timeoutMs);
  });
}

async function deleteCurrentChat(signal?: AbortSignal): Promise<{
  deleted: boolean;
  reason?: string;
  diagnostics?: Record<string, unknown>;
}> {
  let clickedMenuLabel: string | null = null;
  let foundMenuItems: string[] = [];
  let sidebarFoundMenuItems: string[] = [];

  const finalizeDelete = async (
    deleteItem: HTMLElement,
    strategy: string,
    extra: Record<string, unknown> = {}
  ) => {
    const targetLabel = getButtonMatchText(deleteItem);
    triggerButtonClick(deleteItem);
    const confirmed = await confirmDeleteDialog(signal);
    if (!confirmed && hasOpenConfirmDialog()) {
      return {
        deleted: false,
        reason: 'Delete confirmation dialog did not confirm.',
        diagnostics: { strategy, targetLabel, confirmed, ...extra },
      };
    }
    await sleep(650, signal);
    return {
      deleted: true,
      diagnostics: { strategy, targetLabel, confirmed, ...extra },
    };
  };

  // Strategy 1: Header "More actions" menu
  const menuBtn = findHeaderMoreActionsButton();
  if (menuBtn) {
    clickedMenuLabel = describeElement(menuBtn);
    triggerButtonClick(menuBtn);
    await sleep(500, signal);

    const headerResult = findDeleteMenuItem();
    foundMenuItems = headerResult.foundMenuItems;

    if (headerResult.deleteItem) {
      return await finalizeDelete(headerResult.deleteItem, 'header', {
        clickedMenuLabel,
      });
    }

    dispatchEscapeKey();
    await sleep(200, signal);
  }

  // Strategy 2: Active sidebar chat item overflow/delete menu fallback
  const activeSidebarItems = querySelectorAllDeepUnion([
    'nav [aria-current="page"]',
    '[role="navigation"] [aria-current="page"]',
    '[role="treeitem"][aria-selected="true"]',
    '[role="listitem"][aria-selected="true"]',
    '[role="option"][aria-selected="true"]',
  ]).filter((el): el is HTMLElement => el instanceof HTMLElement && isElementVisible(el));

  for (const activeItem of activeSidebarItems) {
    activeItem.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true }));
    activeItem.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true, cancelable: true }));
    await sleep(150, signal);

    const container = activeItem.parentElement ?? activeItem;
    const actionButtons = Array.from(
      container.querySelectorAll(
        'button[aria-label*="More" i], button[title*="More" i], button[aria-label*="Option" i], button[aria-label*="Delete" i]'
      )
    ).filter((el): el is HTMLElement => el instanceof HTMLElement && isElementVisible(el));

    const directDelete = actionButtons.find((btn) => {
      const label = getButtonMatchText(btn);
      return /\bdelete\b/i.test(label) && !/\b(cancel|undelete)\b/i.test(label);
    });
    if (directDelete) {
      return await finalizeDelete(directDelete, 'sidebar-direct');
    }

    if (actionButtons.length > 0) {
      triggerButtonClick(actionButtons[0]);
      await sleep(450, signal);
      const sidebarResult = findDeleteMenuItem();
      sidebarFoundMenuItems = sidebarResult.foundMenuItems;

      if (sidebarResult.deleteItem) {
        return await finalizeDelete(sidebarResult.deleteItem, 'sidebar-menu', {
          clickedMenuLabel: describeElement(actionButtons[0]),
        });
      }

      dispatchEscapeKey();
      await sleep(150, signal);
    }
  }

  return {
    deleted: false,
    reason: 'Could not find Delete option on this Copilot chat.',
    diagnostics: {
      clickedMenuLabel,
      foundMenuItems,
      sidebarFoundMenuItems,
      activeSidebarCount: activeSidebarItems.length,
    },
  };
}

const FEEDBACK_ACTION_SELECTORS = [
  'button[data-testid="CopyButtonTestId"]',
  'button[aria-label="Copy Response" i]',
  'button[aria-label="Copy message" i]',
  'button[aria-label="I like something" i]',
  'button[aria-label="I don\'t like something" i]',
  'button[aria-label="Like" i]',
  'button[aria-label="Dislike" i]',
  'button[aria-label="Read aloud" i]',
  'button[aria-label*="Good response" i]',
  'button[aria-label*="Bad response" i]',
  'button[aria-label*="Thumbs up" i]',
  'button[aria-label*="Thumbs down" i]',
  'button[data-testid*="thumbs-up" i]',
  'button[data-testid*="thumbs-down" i]',
];

function countVisibleFeedbackButtons(): { count: number; labels: string[] } {
  const buttons = querySelectorAllDeepUnion(FEEDBACK_ACTION_SELECTORS);
  let count = 0;
  const labels: string[] = [];
  for (const btn of buttons) {
    if (!isElementVisible(btn)) continue;
    count++;
    if (labels.length < 4) {
      labels.push(describeElement(btn));
    }
  }
  return { count, labels };
}

function hasVisibleFeedbackInContainer(root: Element | null): boolean {
  if (!root) return false;
  const joined = FEEDBACK_ACTION_SELECTORS.join(', ');
  const roots = collectRoots(root);
  for (const r of roots) {
    let matches: NodeListOf<Element>;
    try {
      matches = r.querySelectorAll(joined);
    } catch {
      continue;
    }
    for (const el of matches) {
      if (isElementVisible(el)) return true;
    }
  }
  return false;
}

function latestTurnHasCompletionBar(latestNode: Element | null): boolean {
  if (!latestNode) return false;
  const article = latestNode.closest('[role="article"]');
  if (article) {
    return (
      hasVisibleFeedbackInContainer(article) ||
      hasVisibleFeedbackInContainer(article.nextElementSibling)
    );
  }
  return (
    hasVisibleFeedbackInContainer(latestNode) ||
    hasVisibleFeedbackInContainer(latestNode.parentElement) ||
    hasVisibleFeedbackInContainer(latestNode.parentElement?.nextElementSibling ?? null)
  );
}

function scrollChatToBottom(): void {
  const candidates = new Set<HTMLElement>();
  const latestMsg = querySelectorAllDeep(ASSISTANT_MESSAGE_SELECTORS).pop();
  if (latestMsg instanceof HTMLElement) {
    let curr: HTMLElement | null = latestMsg.parentElement;
    while (curr && curr !== document.body) {
      if (curr.scrollHeight > curr.clientHeight + 20) {
        candidates.add(curr);
      }
      curr = curr.parentElement;
    }
  }
  for (const container of querySelectorAllDeepUnion(['[role="main"]', 'main'])) {
    if (container instanceof HTMLElement && container.scrollHeight > container.clientHeight + 20) {
      candidates.add(container);
    }
    if (container instanceof HTMLElement) {
      for (const child of container.querySelectorAll('*')) {
        if (child instanceof HTMLElement && child.scrollHeight > child.clientHeight + 20) {
          const overflow = window.getComputedStyle(child).overflowY;
          if (overflow === 'auto' || overflow === 'scroll') {
            candidates.add(child);
          }
        }
      }
    }
  }
  for (const el of candidates) {
    try {
      el.scrollTop = el.scrollHeight;
    } catch {
      // ignore non-scrollable edge cases
    }
  }
}

interface ActivePollState {
  jobId: string;
  baselineCount: number;
  baselineLastText: string;
  baselineTexts: Set<string>;
  baselineFeedbackCount: number;
  submittedPrompt: string;
  submittedAt: number;
  retriedSubmit: boolean;
  composer: HTMLElement | null;
}

let activePollState: ActivePollState | null = null;

function clickSendNow(composer: HTMLElement): void {
  const matches = querySelectorAllDeep(SEND_BUTTON_SELECTORS);
  const sendBtn = matches.find((el) => isElementVisible(el)) as HTMLElement | undefined;
  if (sendBtn) {
    sendBtn.click();
  } else {
    dispatchEnter(composer);
  }
}

async function handleSubmit(
  jobId: string,
  prompt: string,
  images: TicketImagePayload[],
  contextFile: ContextFileAttachment | undefined,
  shouldStartNewChat = false
): Promise<CopilotSubmitResponse> {
  if (activeAbortController) {
    activeAbortController.abort();
  }
  const controller = new AbortController();
  activeAbortController = controller;
  activeJobId = jobId;

  try {
    if (shouldStartNewChat) {
      await startNewChat(controller.signal);
    }

    const composer = await waitForComposer(controller.signal);
    scrollChatToBottom();
    await sleep(100, controller.signal);
    const baseline = readAssistantMessages(prompt);
    const baselineCount = baseline.length;
    const baselineLastText = baselineCount > 0 ? baseline[baselineCount - 1] : '';
    const baselineTexts = new Set(baseline.map(normalizeCompare));
    const baselineFeedbackCount = countVisibleFeedbackButtons().count;

    // Always attach ALL captured ticket images (+ full context .txt file when oversized)
    const { imagesAttached, contextFileAttached } = await attachAllFiles(
      images,
      contextFile,
      composer,
      controller.signal
    );

    insertPromptText(composer, prompt);

    // Save poll state BEFORE clicking send so synchronous polling from the
    // unthrottled MV3 service worker never misses a fast response.
    activePollState = {
      jobId,
      baselineCount,
      baselineLastText,
      baselineTexts,
      baselineFeedbackCount,
      submittedPrompt: prompt,
      submittedAt: Date.now(),
      retriedSubmit: false,
      composer,
    };

    // Short micro-delay via Promise.resolve + click without long throttled sleeps
    await sleep(120, controller.signal);
    clickSendNow(composer);

    return { ok: true, imagesAttached, contextFileAttached };
  } catch (err: unknown) {
    activePollState = null;
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { ok: false, cancelled: true, error: 'Cancelled by user.' };
    }
    if (err instanceof Error && err.message === 'LOGIN_REQUIRED') {
      return {
        ok: false,
        requiresLogin: true,
        error: 'Microsoft 365 Copilot requires sign-in. Open the Copilot tab to sign in and try again.',
      };
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * 100% synchronous DOM poll driven by the unthrottled MV3 service worker —
 * avoids Chrome/Edge background-tab setTimeout throttling completely!
 */
function handlePoll(jobId: string): CopilotPollResponse {
  if (!activePollState || activePollState.jobId !== jobId) {
    return {
      ok: false,
      streaming: false,
      hasNewContent: false,
      hasCompletionBar: false,
      latestText: '',
      error: 'No active Copilot submission for this job.',
    };
  }

  if (isLoginPage()) {
    return {
      ok: true,
      streaming: false,
      hasNewContent: false,
      hasCompletionBar: false,
      latestText: '',
      isLoginPage: true,
    };
  }

  scrollChatToBottom();
  const msgResult = readAssistantMessagesWithMeta(activePollState.submittedPrompt);
  const messages = msgResult.texts;
  const latestText = messages.length > 0 ? messages[messages.length - 1] : '';
  const latestNorm = latestText ? normalizeCompare(latestText) : '';
  const hasNewContent =
    latestText.length > 0 && !activePollState.baselineTexts.has(latestNorm);
  const streamDebug = getStreamingDebug();
  const streaming = streamDebug.streaming;
  const feedback = countVisibleFeedbackButtons();
  const feedbackCount = feedback.count;
  const turnHasBar = latestTurnHasCompletionBar(msgResult.latestNode);
  const hasCompletionBar = hasNewContent && turnHasBar;
  const composerRemainingLen = activePollState.composer
    ? (
        activePollState.composer.innerText ||
        activePollState.composer.textContent ||
        (activePollState.composer as HTMLInputElement).value ||
        ''
      ).trim().length
    : 0;

  const dismissedConflict = dismissFileConflictDialogIfPresent();
  if (dismissedConflict && activePollState.composer && composerRemainingLen > 0) {
    activePollState.retriedSubmit = false;
  }

  // Retry Send/Enter once if the text is still sitting unsent in the composer after 2s
  if (
    !hasNewContent &&
    !streaming &&
    !activePollState.retriedSubmit &&
    Date.now() - activePollState.submittedAt >= 2000 &&
    activePollState.composer &&
    composerRemainingLen > 0
  ) {
    activePollState.retriedSubmit = true;
    clickSendNow(activePollState.composer);
  }

  return {
    ok: true,
    streaming,
    hasNewContent,
    hasCompletionBar,
    latestText,
    diagnostics: {
      feedbackCount,
      baselineFeedbackCount: activePollState.baselineFeedbackCount,
      messageCount: messages.length,
      baselineCount: activePollState.baselineCount,
      matchedStopMeta: streamDebug.matchedStopMeta,
      matchedMessageSelector: msgResult.matchedSelector,
      visibleButtonLabels: !hasCompletionBar ? collectVisibleButtonLabels() : undefined,
      feedbackButtonLabels: feedback.labels,
      composerRemainingLen,
    },
  };
}

function install(): void {
  const win = window as CopilotWindow;
  if (win[COPILOT_BRIDGE_FLAG]) return;
  win[COPILOT_BRIDGE_FLAG] = true;

  chrome.runtime.onMessage.addListener(
    (
      message: BackgroundToCopilotMessage,
      _sender,
      sendResponse: (response: unknown) => void
    ) => {
      if (!message || typeof message !== 'object') return false;

      if (message.type === 'COPILOT_PING') {
        const login = isLoginPage();
        const ready = !login && Boolean(querySelectorDeep(INPUT_SELECTORS));
        const res: CopilotPingResponse = {
          ok: true,
          ready,
          isLoginPage: login,
          url: window.location.href,
        };
        sendResponse(res);
        return false;
      }

      if (message.type === 'COPILOT_CANCEL') {
        if (!message.jobId || message.jobId === activeJobId) {
          activeAbortController?.abort();
          activePollState = null;
        }
        sendResponse({ ok: true });
        return false;
      }

      if (message.type === 'COPILOT_SUBMIT') {
        handleSubmit(
          message.jobId,
          message.prompt,
          message.images ?? [],
          message.contextFile,
          Boolean(message.startNewChat)
        )
          .then((res) => sendResponse(res))
          .catch((err: unknown) =>
            sendResponse({
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            })
          );
        return true;
      }

      if (message.type === 'COPILOT_POLL') {
        try {
          sendResponse(handlePoll(message.jobId));
        } catch (err: unknown) {
          sendResponse({
            ok: false,
            streaming: false,
            hasNewContent: false,
            hasCompletionBar: false,
            latestText: '',
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return false;
      }

      if (message.type === 'COPILOT_NEW_CHAT') {
        startNewChat()
          .then((started) => sendResponse({ ok: true, started }))
          .catch((err: unknown) =>
            sendResponse({
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            })
          );
        return true;
      }

      if (message.type === 'COPILOT_DELETE_CHAT') {
        deleteCurrentChat()
          .then((res) => sendResponse({ ok: true, ...res }))
          .catch((err: unknown) =>
            sendResponse({
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            })
          );
        return true;
      }

      return false;
    }
  );
}

install();
