import { contextBridge, ipcRenderer } from "electron";
import type {
  AddAccountInput,
  AppSettings,
  EmailLeakCheckResult,
  EmailMessageDetail,
  InboxMessageListResult,
  InboxMessageQueryOptions,
  McpActivityEvent,
  PlanApplyProgressEvent,
  SendEmailInput,
  SendEmailResult,
  SenderGroup,
  SenderQueryOptions,
  SortMoveItem,
  SortPlan,
  SyncProgressEvent,
  TestAccountInput,
  UnsubscribeRequest,
  UnsubscribeResult,
  UpdateAccountInput,
  UpdateEmailFlagsInput,
} from "../shared/types.js";

const api = {
  accounts: {
    list: () => ipcRenderer.invoke("accounts:list"),
    detectProvider: (email: string) =>
      ipcRenderer.invoke("accounts:detectProvider", email),
    test: (input: TestAccountInput) => ipcRenderer.invoke("accounts:test", input),
    add: (input: AddAccountInput) => ipcRenderer.invoke("accounts:add", input),
    update: (input: UpdateAccountInput) =>
      ipcRenderer.invoke("accounts:update", input),
    disconnect: (accountId: string) =>
      ipcRenderer.invoke("accounts:disconnect", accountId),
    delete: (accountId: string) => ipcRenderer.invoke("accounts:delete", accountId),
    microsoftLogin: (
      clientId: string,
      loginHint?: string,
      targetAccountId?: string,
    ) =>
      ipcRenderer.invoke(
        "accounts:microsoftLogin",
        clientId,
        loginHint,
        targetAccountId,
      ),
    sync: (accountId: string, folderPath?: string, limit?: number) =>
      ipcRenderer.invoke("accounts:sync", accountId, folderPath, limit),
  },
  folders: {
    list: (accountId?: string) => ipcRenderer.invoke("folders:list", accountId),
  },
  emails: {
    stats: (accountId?: string, folderPath?: string) =>
      ipcRenderer.invoke("emails:stats", accountId, folderPath),
    senderGroups: (opts: SenderQueryOptions) =>
      ipcRenderer.invoke("emails:senderGroups", opts),
    search: (query: string, accountId?: string) =>
      ipcRenderer.invoke("emails:search", query, accountId),
    list: (opts: InboxMessageQueryOptions): Promise<InboxMessageListResult> =>
      ipcRenderer.invoke("emails:list", opts),
    getBody: (params: {
      accountId: string;
      folderPath: string;
      uid: number;
      markSeen?: boolean;
    }): Promise<EmailMessageDetail> =>
      ipcRenderer.invoke("emails:getBody", params),
    setFlags: (params: UpdateEmailFlagsInput): Promise<void> =>
      ipcRenderer.invoke("emails:setFlags", params),
    moveSingle: (params: {
      accountId: string;
      sourceFolder: string;
      uid: number;
      destFolder: string;
    }): Promise<{ movedCount: number; destUids: number[]; resolvedDest: string }> =>
      ipcRenderer.invoke("emails:moveSingle", params),
    deleteForever: (params: {
      accountId: string;
      folderPath: string;
      uid: number;
    }): Promise<void> =>
      ipcRenderer.invoke("emails:deleteForever", params),
    saveAttachment: (params: {
      accountId: string;
      folderPath: string;
      uid: number;
      attachmentId: string;
    }): Promise<{ saved: boolean; filePath: string | null }> =>
      ipcRenderer.invoke("emails:saveAttachment", params),
    send: (input: SendEmailInput): Promise<SendEmailResult> =>
      ipcRenderer.invoke("emails:send", input),
    unsubscribe: (
      req: UnsubscribeRequest,
      opts?: { openBrowserIfNeeded?: boolean },
    ): Promise<UnsubscribeResult> =>
      ipcRenderer.invoke("emails:unsubscribe", req, opts),
    markUnsubscribed: (params: {
      accountId: string;
      senderKey: string;
      status?: "confirmed" | "pending" | "failed";
      method?: string;
      targetUrl?: string | null;
      detail?: string | null;
    }): Promise<string> =>
      ipcRenderer.invoke("emails:markUnsubscribed", params),
  },
  plans: {
    list: () => ipcRenderer.invoke("plans:list"),
    createFromSenders: (params: {
      title?: string;
      selections: Array<{
        group: SenderGroup;
        destFolder: string;
        matchBy?: "sender" | "domain";
      }>;
    }) => ipcRenderer.invoke("plans:createFromSenders", params),
    createFromRules: (accountId?: string) =>
      ipcRenderer.invoke("plans:createFromRules", accountId),
    importJson: (accountId: string, rawJson: string) =>
      ipcRenderer.invoke("plans:importJson", accountId, rawJson),
    toggleMove: (planId: string, moveId: string, checked: boolean) =>
      ipcRenderer.invoke("plans:toggleMove", planId, moveId, checked),
    removeMove: (planId: string, moveId: string) =>
      ipcRenderer.invoke("plans:removeMove", planId, moveId),
    delete: (planId: string) => ipcRenderer.invoke("plans:delete", planId),
    apply: (planId: string) => ipcRenderer.invoke("plans:apply", planId),
  },
  rules: {
    list: () => ipcRenderer.invoke("rules:list"),
    saveMovesAsRules: (moves: SortMoveItem[]) =>
      ipcRenderer.invoke("rules:saveMovesAsRules", moves),
    toggle: (ruleId: string, enabled: boolean) =>
      ipcRenderer.invoke("rules:toggle", ruleId, enabled),
    delete: (ruleId: string) => ipcRenderer.invoke("rules:delete", ruleId),
  },
  history: {
    list: () => ipcRenderer.invoke("history:list"),
    undo: (historyId: string) => ipcRenderer.invoke("history:undo", historyId),
  },
  ai: {
    buildPrompt: (opts: {
      accountId?: string;
      folderPath?: string;
      onlyUnknown?: boolean;
    }) => ipcRenderer.invoke("ai:buildPrompt", opts),
    runBuiltin: (accountId: string, folderPath?: string) =>
      ipcRenderer.invoke("ai:runBuiltin", accountId, folderPath),
    hasApiKey: () => ipcRenderer.invoke("ai:hasApiKey"),
    saveApiKey: (apiKey: string) => ipcRenderer.invoke("ai:saveApiKey", apiKey),
  },
  settings: {
    get: () => ipcRenderer.invoke("settings:get"),
    save: (partial: Partial<AppSettings>) =>
      ipcRenderer.invoke("settings:save", partial),
  },
  mcp: {
    status: () => ipcRenderer.invoke("mcp:status"),
    activity: () => ipcRenderer.invoke("mcp:activity"),
    getStdioCommand: () => ipcRenderer.invoke("mcp:getStdioCommand"),
  },
  app: {
    openExternal: (url: string) => ipcRenderer.invoke("app:openExternal", url),
  },
  security: {
    checkEmailLeaks: (email: string): Promise<EmailLeakCheckResult> =>
      ipcRenderer.invoke("security:checkEmailLeaks", email),
  },
  events: {
    onSyncProgress: (cb: (ev: SyncProgressEvent) => void) => {
      const listener = (_: unknown, ev: SyncProgressEvent) => cb(ev);
      ipcRenderer.on("sync:progress", listener);
      return (): void => {
        ipcRenderer.removeListener("sync:progress", listener);
      };
    },
    onPlanProgress: (cb: (ev: PlanApplyProgressEvent) => void) => {
      const listener = (_: unknown, ev: PlanApplyProgressEvent) => cb(ev);
      ipcRenderer.on("plan:progress", listener);
      return (): void => {
        ipcRenderer.removeListener("plan:progress", listener);
      };
    },
    onMcpActivity: (cb: (ev: McpActivityEvent) => void) => {
      const listener = (_: unknown, ev: McpActivityEvent) => cb(ev);
      ipcRenderer.on("mcp:activity", listener);
      return (): void => {
        ipcRenderer.removeListener("mcp:activity", listener);
      };
    },
    onPlanUpdated: (cb: (plan: SortPlan) => void) => {
      const listener = (_: unknown, plan: SortPlan) => cb(plan);
      ipcRenderer.on("plans:updated", listener);
      return (): void => {
        ipcRenderer.removeListener("plans:updated", listener);
      };
    },
  },
};

contextBridge.exposeInMainWorld("sortbox", api);
export type SortBoxApi = typeof api;
