export const ANALYTICS_TABS = [
    { key: "transfer-gaps", label: "Transfer gaps" },
    { key: "failures", label: "Failures" },
    { key: "unpriced", label: "Unpriced" },
] as const;

export type AnalyticsTab = (typeof ANALYTICS_TABS)[number]["key"];

export function isAnalyticsTab(
    value: string | undefined,
): value is AnalyticsTab {
    return ANALYTICS_TABS.some((tab) => tab.key === value);
}

export function parseAnalyticsTab(value: string | undefined): AnalyticsTab {
    return isAnalyticsTab(value) ? value : "transfer-gaps";
}

export const AnalyticsTabs = ({ active }: { active: AnalyticsTab }) => (
    <nav
        class="tabs tabs-border tabs-sm shrink-0 flex-nowrap"
        aria-label="Analytics sections"
    >
        {ANALYTICS_TABS.map((tab) => (
            <a
                href={`/analytics?tab=${tab.key}`}
                class={`tab ${active === tab.key ? "tab-active" : ""}`}
                aria-current={active === tab.key ? "page" : undefined}
                hx-get={`/analytics?tab=${tab.key}`}
                hx-target="#main-content"
                hx-swap="innerHTML"
                hx-push-url="true"
                safe
            >
                {tab.label}
            </a>
        ))}
    </nav>
);
