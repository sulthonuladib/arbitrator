import type { PropsWithChildren } from "@kitajs/html";

type Props = PropsWithChildren<{
    /** id of the filter form this button submits. */
    form: string;
    page: number;
    disabled: boolean;
    edge?: boolean;
    /** Replaces the joined-group style. */
    class?: string;
}>;

export const PageButton = ({
    form,
    page,
    disabled,
    edge,
    class: className = "join-item btn btn-sm sm:btn-md",
    children,
}: Props) => (
    <button
        type="submit"
        form={form}
        name="page"
        value={page.toString()}
        disabled={disabled}
        class={`${className} ${edge ? "hidden sm:inline-flex" : ""}`}
    >
        {children}
    </button>
);
