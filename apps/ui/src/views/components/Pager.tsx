import { PageButton } from "./PageButton";

const BUTTON = "btn btn-outline btn-sm border-base-content/20";

/** Previous and next around the current page, which is text, not a button. */
export const Pager = ({
    form,
    page,
    pages,
}: {
    /** id of the filter form the buttons submit. */
    form: string;
    page: number;
    pages: number;
}) => (
    <nav class="flex items-center gap-3" aria-label="Pages">
        <PageButton
            form={form}
            page={page - 1}
            disabled={page <= 1}
            class={BUTTON}
        >
            Previous
        </PageButton>
        <span class="text-sm tabular-nums text-base-content/70">
            {page} of {pages}
        </span>
        <PageButton
            form={form}
            page={page + 1}
            disabled={page >= pages}
            class={BUTTON}
        >
            Next
        </PageButton>
    </nav>
);
