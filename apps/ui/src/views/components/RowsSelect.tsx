type Props = {
    /** id of the filter form this select belongs to. */
    form: string;
    options: readonly number[];
    limit: number;
};

/**
 * Rows per page, below a table whose filter form sits in the navbar. `form=`
 * only adds the value to the form: `input` events bubble through the page, not
 * to the form, so the select submits it. No `page` is sent, so it starts over at
 * the first one.
 */
export const RowsSelect = ({ form, options, limit }: Props) => (
    <label class="select select-sm w-24">
        <span class="sr-only">Rows per page</span>
        <select name="limit" form={form} onchange="this.form.requestSubmit()">
            {options.map((option) => (
                <option value={option.toString()} selected={limit === option}>
                    {option} rows
                </option>
            ))}
        </select>
    </label>
);
