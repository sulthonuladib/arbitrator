/** A list that failed to load, with a retry that keeps the current filters. */
export const LoadError = ({
    title,
    message,
    url,
    target,
    indicator,
}: {
    title: string;
    message?: string;
    /** List endpoint with the current query, e.g. `/analytics/list?page=1`. */
    url: string;
    target: string;
    indicator: string;
}) => (
    <div
        class="alert alert-error alert-vertical sm:alert-horizontal"
        role="alert"
    >
        <div class="min-w-0">
            <p class="font-medium" safe>
                {title}
            </p>
            {message ? (
                <p class="text-sm wrap-anywhere" safe>
                    {message}
                </p>
            ) : null}
        </div>
        <button
            type="button"
            class="btn btn-sm"
            hx-get={url}
            hx-target={target}
            hx-swap="outerMorph"
            hx-indicator={indicator}
        >
            Try again
        </button>
    </div>
);
