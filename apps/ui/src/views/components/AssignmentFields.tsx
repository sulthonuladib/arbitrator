export const ExchangeSymbolInput = ({
    id = "exchange-symbol-input",
    value,
    invalid = false,
    describedBy,
    ariaLabel = "Exchange symbol",
    focusOnLoad = false,
    placeholder,
}: {
    id?: string;
    value: string;
    invalid?: boolean;
    describedBy?: string;
    ariaLabel?: string | null;
    focusOnLoad?: boolean;
    placeholder?: string;
}) => (
    <input
        id={id}
        type="text"
        name="exchangeSymbol"
        value={value}
        maxlength="255"
        autocomplete="off"
        placeholder={placeholder}
        class={`input min-h-11 w-full bg-base-100 font-mono ${invalid ? "input-error" : ""}`}
        aria-label={ariaLabel ?? undefined}
        aria-invalid={invalid ? "true" : undefined}
        aria-describedby={describedBy}
        data-autofocus={focusOnLoad ? "true" : undefined}
    />
);

/** Inline validation message. Swapped into a `role="alert"` region. */
export const AssignmentError = ({ message }: { message: string }) => (
    <p class="text-sm text-error">{message}</p>
);
