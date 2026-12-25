type Props = {
    heading: string;
    /** Set on an htmx response to update the navbar title out-of-band. */
    oob?: boolean;
};

export const PageHeading = ({ heading, oob }: Props) => (
    <h1
        id="page-heading"
        class="truncate text-xl font-semibold"
        {...(oob ? { "hx-swap-oob": "true" } : {})}
        safe
    >
        {heading}
    </h1>
);
