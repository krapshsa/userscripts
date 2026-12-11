// ==UserScript==
// @name         ChatGPT Bulk Delete Conversations
// @namespace    https://chatgpt.com/
// @version      3.1.0
// @description  Select and bulk delete ChatGPT conversations from the sidebar.
// @author       vcc
// @match        https://chatgpt.com/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=chatgpt.com
// @noframes
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(() => {
    'use strict';

    const CLASS = {
        checkbox: 'chatgpt-bulk-checkbox',
        itemCheckbox: 'chatgpt-bulk-item-checkbox',
        selected: 'chatgpt-bulk-selected',
        row: 'chatgpt-bulk-row',
        toolbar: 'chatgpt-bulk-toolbar',
        toolbarAnchor: 'chatgpt-bulk-toolbar-anchor',
        toolbarRow: 'chatgpt-bulk-toolbar-row',
    };

    const SELECTOR = {
        historyContainer: '[data-sidebar-project-container-id="chats"]',
        historyListFallback: '[data-sidebar-archive-list^="chatgpt:chats"]',
        section: 'section[data-app-action-sidebar-section]',
        sectionToggle: 'button[data-app-action-sidebar-section-toggle]',
        conversationRow: '[data-sidebar-archive-chatgpt-id]',
        conversationTitle: '[data-thread-title]',
        options: 'button[aria-haspopup="menu"]',
        menu: '[role="menu"]',
        deleteAction: '[role="menu"][data-state="open"] [role="menuitem"][data-color="danger"], [data-testid="delete-chat-menu-item"]',
        dialog: '[role="dialog"]',
        confirmDeleteButton: 'button[data-testid="delete-conversation-confirm-button"], [role="dialog"][data-state="open"] form button[type="submit"][class*="danger"]',
    };

    function css(strings, ...values) {
        const raw = strings.reduce((acc, str, i) => acc + str + (values[i] || ''), '');
        const style = document.createElement('style');
        style.textContent = raw;
        (document.head || document.documentElement).appendChild(style);
    }

    css`
        .${CLASS.checkbox} {
            appearance: auto;
            -webkit-appearance: checkbox;
            width: 18px;
            height: 18px;
            margin: 0;
            accent-color: #10a37f;
            cursor: pointer;
            pointer-events: auto;
        }

        .${CLASS.checkbox}:disabled {
            cursor: not-allowed;
            opacity: .55;
        }

        .${CLASS.row} {
            position: relative;
        }

        .${CLASS.row} > .${CLASS.itemCheckbox} {
            position: absolute;
            inset-inline-start: 10px;
            top: 50%;
            z-index: 4;
            transform: translateY(-50%);
        }

        /* Reserve checkbox space before sync() decorates newly loaded rows. */
        ${SELECTOR.historyContainer} ${SELECTOR.conversationRow},
        .${CLASS.row} {
            padding-inline-start: 36px !important;
        }

        .${CLASS.selected} {
            background: rgba(16, 163, 127, .12) !important;
        }

        .${CLASS.toolbarRow} {
            align-items: center !important;
            justify-content: flex-start !important;
        }

        .${CLASS.toolbarAnchor} {
            width: auto !important;
            flex: 0 0 auto !important;
            padding-inline-end: 4px !important;
        }

        .${CLASS.toolbar} {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            margin-inline-start: 4px;
            font-size: 12px;
            vertical-align: middle;
        }

        .${CLASS.toolbar} button {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 28px;
            height: 28px;
            padding: 0;
            border: 0;
            border-radius: 6px;
            background: transparent;
            color: #e5484d;
            cursor: pointer;
        }

        .${CLASS.toolbar} button:hover:not(:disabled) {
            background: rgba(229, 72, 77, .12);
        }

        .${CLASS.toolbar} button:disabled {
            cursor: not-allowed;
            opacity: .45;
        }

        .${CLASS.toolbar} [hidden] {
            display: none;
        }
    `;

    function isVisible(element) {
        if (!element) {
            return false;
        }
        const style = getComputedStyle(element);
        return style.display !== 'none'
            && style.visibility !== 'hidden'
            && style.opacity !== '0'
            && element.getClientRects().length > 0;
    }

    function isOperable(element) {
        return isVisible(element)
            && !element.disabled
            && element.getAttribute('aria-disabled') !== 'true';
    }

    function waitFor(find, timeout, label) {
        const check = () => {
            try {
                return find() || null;
            } catch {
                return null;
            }
        };
        const initial = check();
        if (initial) {
            return Promise.resolve(initial);
        }

        return new Promise((resolve, reject) => {
            const observer = new MutationObserver(() => {
                const result = check();
                if (!result) {
                    return;
                }
                clearTimeout(timer);
                observer.disconnect();
                resolve(result);
            });
            const timer = setTimeout(() => {
                observer.disconnect();
                reject(new Error(`Timed out waiting for ${label}`));
            }, timeout);
            observer.observe(document.body, {
                childList: true,
                subtree: true,
                attributes: true,
            });
        });
    }

    class ChatGPTBulkDelete {
        constructor() {
            this.selected = new Set();
            this.running = false;
            this.syncQueued = false;
            this.toolbar = null;
            this.countLabel = null;
            this.deleteButton = null;
            this.selectAll = null;
        }

        init() {
            new MutationObserver(() => this.scheduleSync()).observe(document.body, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: [
                    'data-sidebar-archive-chatgpt-id',
                    'data-app-action-sidebar-section-collapsed',
                    'aria-expanded',
                ],
            });
            this.sync();
        }

        scheduleSync() {
            if (this.syncQueued) {
                return;
            }
            this.syncQueued = true;
            requestAnimationFrame(() => {
                this.syncQueued = false;
                this.sync();
            });
        }

        getHistoryContainer() {
            return document.querySelector(SELECTOR.historyContainer)
                ?? document.querySelector(SELECTOR.historyListFallback)?.closest(SELECTOR.section)
                ?? null;
        }

        getConversationRows() {
            return [...(this.getHistoryContainer()?.querySelectorAll(SELECTOR.conversationRow) ?? [])];
        }

        getConversationId(row) {
            return row?.dataset.sidebarArchiveChatgptId ?? null;
        }

        getConversationTitle(row) {
            return row?.getAttribute('aria-label')?.trim()
                || row?.querySelector(SELECTOR.conversationTitle)?.textContent?.trim()
                || 'conversation';
        }

        getRowCheckbox(row) {
            return [...row.children].find(
                child => child instanceof HTMLInputElement && child.classList.contains(CLASS.itemCheckbox)
            ) ?? null;
        }

        isHistoryCollapsed() {
            const section = this.getHistoryContainer()?.querySelector(SELECTOR.section)
                ?? this.getHistoryContainer()?.closest(SELECTOR.section);
            return section?.getAttribute('data-app-action-sidebar-section-collapsed') === 'true';
        }

        sync() {
            const rows = this.getConversationRows();

            for (const row of rows) {
                const conversationId = this.getConversationId(row);
                if (!conversationId) {
                    continue;
                }
                row.classList.add(CLASS.row);

                let checkbox = this.getRowCheckbox(row);
                if (!checkbox || checkbox.dataset.conversationId !== conversationId) {
                    if (checkbox) {
                        checkbox.remove();
                    }
                    checkbox = this.createConversationCheckbox(conversationId);
                    row.appendChild(checkbox);
                }
            }

            this.ensureSelectionToolbar();
            this.updateSelectionUI();
        }

        createConversationCheckbox(conversationId) {
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.className = `${CLASS.checkbox} ${CLASS.itemCheckbox}`;
            checkbox.dataset.conversationId = conversationId;
            for (const eventName of ['pointerdown', 'mousedown', 'click']) {
                checkbox.addEventListener(eventName, event => event.stopPropagation());
            }
            checkbox.addEventListener('change', event => {
                if (event.currentTarget.checked) {
                    this.selected.add(conversationId);
                } else {
                    this.selected.delete(conversationId);
                }
                this.updateSelectionUI();
            });
            return checkbox;
        }

        ensureSelectionToolbar() {
            if (this.toolbar?.isConnected) {
                return;
            }

            const anchor = this.findSelectionToolbarAnchor();
            if (!anchor) {
                return;
            }

            const selectAll = document.createElement('input');
            selectAll.type = 'checkbox';
            selectAll.className = CLASS.checkbox;
            selectAll.title = 'Select all visible conversations';
            selectAll.setAttribute('aria-label', selectAll.title);
            for (const eventName of ['pointerdown', 'mousedown', 'click']) {
                selectAll.addEventListener(eventName, event => event.stopPropagation());
            }
            selectAll.addEventListener('change', event => {
                for (const conversationId of this.getVisibleConversationIds()) {
                    if (event.currentTarget.checked) {
                        this.selected.add(conversationId);
                    } else {
                        this.selected.delete(conversationId);
                    }
                }
                this.updateSelectionUI();
            });

            const countLabel = document.createElement('span');
            const deleteButton = document.createElement('button');
            deleteButton.type = 'button';
            deleteButton.textContent = '🗑';
            deleteButton.title = 'Delete selected conversations';
            deleteButton.setAttribute('aria-label', deleteButton.title);
            deleteButton.addEventListener('pointerdown', event => event.stopPropagation());
            deleteButton.addEventListener('click', event => {
                event.stopPropagation();
                void this.deleteSelectedConversations();
            });

            const toolbar = document.createElement('span');
            toolbar.className = CLASS.toolbar;
            toolbar.append(selectAll, countLabel, deleteButton);
            anchor.classList.add(CLASS.toolbarAnchor);
            anchor.parentElement?.classList.add(CLASS.toolbarRow);
            anchor.insertAdjacentElement('afterend', toolbar);

            this.toolbar = toolbar;
            this.countLabel = countLabel;
            this.deleteButton = deleteButton;
            this.selectAll = selectAll;
        }

        findSelectionToolbarAnchor() {
            return this.getHistoryContainer()?.querySelector(SELECTOR.sectionToggle) ?? null;
        }

        getVisibleConversationIds() {
            if (this.isHistoryCollapsed()) {
                return [];
            }
            const checkboxes = this.getHistoryContainer()
                ?.querySelectorAll(`.${CLASS.itemCheckbox}`) ?? [];
            return [...checkboxes]
                .filter(isVisible)
                .map(checkbox => checkbox.dataset.conversationId)
                .filter(Boolean);
        }

        updateSelectionUI() {
            for (const row of this.getConversationRows()) {
                const conversationId = this.getConversationId(row);
                const checkbox = this.getRowCheckbox(row);
                if (!conversationId || !checkbox) {
                    continue;
                }
                const selected = this.selected.has(conversationId);
                checkbox.checked = selected;
                checkbox.disabled = this.running;
                checkbox.setAttribute('aria-label', `Select ${this.getConversationTitle(row)}`);
                row.classList.toggle(CLASS.selected, selected);
            }

            if (!this.toolbar?.isConnected) {
                return;
            }
            const count = this.selected.size;
            this.countLabel.hidden = count === 0;
            this.deleteButton.hidden = count === 0;
            this.countLabel.textContent = String(count);
            this.countLabel.title = `${count} selected`;
            this.countLabel.setAttribute('aria-label', this.countLabel.title);
            this.deleteButton.disabled = this.running;
            this.toolbar.setAttribute('aria-busy', String(this.running));

            const visibleConversationIds = this.getVisibleConversationIds();
            const selectedVisible = visibleConversationIds
                .filter(conversationId => this.selected.has(conversationId)).length;
            this.selectAll.checked = visibleConversationIds.length > 0
                && selectedVisible === visibleConversationIds.length;
            this.selectAll.indeterminate = selectedVisible > 0
                && selectedVisible < visibleConversationIds.length;
            this.selectAll.disabled = this.running || visibleConversationIds.length === 0;
        }

        getConversationDeleteActions() {
            return [...document.querySelectorAll(SELECTOR.deleteAction)]
                .filter(isOperable);
        }

        getConversationDeleteConfirmButtons() {
            return [...document.querySelectorAll(SELECTOR.confirmDeleteButton)]
                .filter(isOperable);
        }

        openMenuButton(button) {
            // Radix DropdownMenu.Trigger opens on left-button pointerdown, not click.
            const pointerDown = new PointerEvent('pointerdown', {
                bubbles: true,
                cancelable: true,
                button: 0,
                ctrlKey: false,
            });
            button.dispatchEvent(pointerDown);
            if (!pointerDown.defaultPrevented) {
                button.click();
            }
        }

        async submitConversationDelete(conversationId) {
            let submitted = false;
            try {
                const row = this.getConversationRows()
                    .find(item => this.getConversationId(item) === conversationId);
                if (!row) {
                    throw new Error(`Conversation not found: ${conversationId}`);
                }

                row.scrollIntoView({ block: 'nearest' });

                const options = await waitFor(() => {
                    const button = row.querySelector(SELECTOR.options);
                    return isOperable(button) ? button : null;
                }, 2500, 'conversation options button');

                const oldDeleteActions = new Set(this.getConversationDeleteActions());
                this.openMenuButton(options);
                const deleteAction = await waitFor(() => {
                    return this.getConversationDeleteActions()
                        .find(item => !oldDeleteActions.has(item));
                }, 2500, 'delete menu item');

                const oldConfirmButtons = new Set(this.getConversationDeleteConfirmButtons());
                deleteAction.click();
                const confirm = await waitFor(() => {
                    return this.getConversationDeleteConfirmButtons()
                        .find(button => !oldConfirmButtons.has(button));
                }, 2500, 'delete confirmation');
                const dialog = confirm.closest(SELECTOR.dialog);
                if (!dialog) {
                    throw new Error('Delete confirmation dialog was not found');
                }

                confirm.click();
                submitted = true;

                // Wait for the modal dialog to finish closing so Radix unlocks
                // pointer events before opening the next conversation's menu.
                await waitFor(
                    () => !dialog.isConnected || !isVisible(dialog),
                    10000,
                    'delete confirmation dialog to close'
                );
            } catch (error) {
                if (error && typeof error === 'object') {
                    error.deleteSubmitted = submitted;
                }
                throw error;
            }
        }

        getVisibleOverlays() {
            return [
                ...document.querySelectorAll(`${SELECTOR.menu}, ${SELECTOR.dialog}`),
            ].filter(isVisible);
        }

        // Dismiss stale menus/dialogs so the next delete starts from a safe UI state.
        async dismissVisibleOverlays() {
            if (this.getVisibleOverlays().length === 0) {
                return true;
            }
            const escapeEvent = () => new KeyboardEvent('keydown', {
                key: 'Escape',
                code: 'Escape',
                bubbles: true,
                cancelable: true,
            });
            if (document.activeElement instanceof Element) {
                document.activeElement.dispatchEvent(escapeEvent());
            }
            document.dispatchEvent(escapeEvent());
            try {
                await waitFor(
                    () => this.getVisibleOverlays().length === 0,
                    1500,
                    'open menu or dialog to close'
                );
                return true;
            } catch {
                return false;
            }
        }

        async deleteSelectedConversations() {
            if (this.running || this.selected.size === 0) {
                return;
            }

            const conversationIds = [...this.selected];
            const submitted = new Set();
            const failed = [];
            let halted = '';
            this.running = true;
            this.updateSelectionUI();

            try {
                if (!await this.dismissVisibleOverlays()) {
                    halted = 'An existing ChatGPT menu or dialog could not be closed.';
                } else {
                    for (const conversationId of conversationIds) {
                        try {
                            await this.submitConversationDelete(conversationId);
                            submitted.add(conversationId);
                        } catch (error) {
                            console.error('[ChatGPT Bulk Delete]', conversationId, error);
                            if (error?.deleteSubmitted) {
                                submitted.add(conversationId);
                                halted = 'A request was submitted, but ChatGPT did not release the dialog.';
                                break;
                            }
                            failed.push(conversationId);
                            if (!await this.dismissVisibleOverlays()) {
                                halted = 'ChatGPT did not return to a safe UI state.';
                                break;
                            }
                        }
                    }
                }
            } finally {
                for (const conversationId of submitted) {
                    this.selected.delete(conversationId);
                }
                this.running = false;
                this.sync();
            }

            const messages = [];
            if (failed.length > 0) {
                messages.push(`${failed.length} conversation(s) could not be submitted.`);
            }
            if (halted) {
                messages.push(halted, 'The remaining conversations were not processed.');
            }
            if (messages.length > 0) {
                alert(messages.join('\n'));
            }
        }
    }

    new ChatGPTBulkDelete().init();
})();
