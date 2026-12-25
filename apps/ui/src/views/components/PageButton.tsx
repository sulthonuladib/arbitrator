import type { PropsWithChildren } from "@kitajs/html";

type Props = PropsWithChildren<{
    /** id of the filter form this button submits. */
    form: string;
    page: number;
    disabled: boolean;
    edge?: boolean;
}>;

export const PageButton = ({ form, page, disabled, edge, children }: Props) => (
    <button
        type="submit"
        form={form}
        name="page"
        value={page.toString()}
        disabled={disabled}
        class={`join-item btn btn-sm sm:btn-md ${edge ? "hidden sm:inline-flex" : ""}`}
    >
        {children}
    </button>
);
