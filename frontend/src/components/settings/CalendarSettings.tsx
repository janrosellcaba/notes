import { useEffect } from "react";
import { useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";

import {
  CONNECT_GOOGLE_URL,
  calendarKeys,
  disconnectCalendarAccount,
  listCalendarAccounts,
  setCalendarSource,
  syncCalendarAccount,
} from "../../lib/calendar";
import { errorMessage } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import { useUi } from "../../stores/ui";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";

const LINK_BUTTON =
  "inline-flex min-h-9 shrink-0 items-center justify-center rounded-[8px] border border-border px-3 text-[13px] font-medium hover:bg-interactive";

/** Google Calendar accounts: connect, pick calendars, reconnect or disconnect. */
export function CalendarSettings() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const pushToast = useUi((state) => state.pushToast);
  const [params, setParams] = useSearchParams();
  const accounts = useQuery({ queryKey: calendarKeys.accounts, queryFn: listCalendarAccounts });

  // The OAuth callback lands on /settings?calendar=connected|error.
  useEffect(() => {
    const outcome = params.get("calendar");
    if (!outcome) return;
    pushToast(outcome === "connected" ? t("calendar.connected") : t("calendar.connectError"));
    const next = new URLSearchParams(params);
    next.delete("calendar");
    setParams(next, { replace: true });
  }, [params, setParams, pushToast, t]);

  async function refresh() {
    await queryClient.invalidateQueries({ queryKey: ["calendar"] });
  }

  async function run(action: () => Promise<void>) {
    try {
      await action();
      await refresh();
    } catch (error) {
      const message = errorMessage(error);
      if (message) pushToast(message);
    }
  }

  const data = accounts.data;
  if (data && !data.configured) {
    return (
      <div className="rounded-[8px] border border-border-subtle bg-canvas px-4 py-3">
        <p className="font-medium">{t("settings.googleCalendar")}</p>
        <p className="mt-0.5 text-[13px] text-fg-muted">{t("calendar.notConfigured")}</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3 rounded-[8px] border border-border-subtle bg-canvas px-4 py-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="font-medium">{t("settings.googleCalendar")}</p>
          <p className="mt-0.5 text-[13px] text-fg-muted">{t("calendar.settingsDetail")}</p>
        </div>
        <a href={CONNECT_GOOGLE_URL} className={LINK_BUTTON}>
          {t("calendar.connectGoogle")}
        </a>
      </div>
      {(data?.accounts ?? []).map((account) => (
        <div key={account.id} className="flex flex-col gap-2 border-t border-border-subtle pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <p className="min-w-0 flex-1 truncate text-[13px] font-medium">{account.email}</p>
            {account.needs_reconnect ? (
              <a href={CONNECT_GOOGLE_URL} className={`${LINK_BUTTON} text-status-blocked`}>
                {t("calendar.reconnect")}
              </a>
            ) : (
              <IconButton label={t("calendar.sync")} onClick={() => void run(() => syncCalendarAccount(account.id))}>
                <RefreshCw size={14} />
              </IconButton>
            )}
            <Button
              variant="consult"
              tone="danger"
              onClick={() => {
                if (!window.confirm(t("calendar.disconnectConfirm").replace("{email}", account.email))) return;
                void run(() => disconnectCalendarAccount(account.id));
              }}
            >
              {t("calendar.disconnect")}
            </Button>
          </div>
          <ul className="flex flex-col gap-1">
            {account.sources.map((source) => (
              <li key={source.id}>
                <label className="flex min-h-8 items-center gap-2 text-[13px] text-fg-secondary">
                  <input
                    type="checkbox"
                    checked={source.active}
                    className="h-3.5 w-3.5 accent-[var(--color-fg)]"
                    onChange={(event) => {
                      const active = event.target.checked;
                      void run(() => setCalendarSource(source.id, active));
                    }}
                  />
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: source.color }} aria-hidden />
                  <span className="truncate">{source.name}</span>
                </label>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
