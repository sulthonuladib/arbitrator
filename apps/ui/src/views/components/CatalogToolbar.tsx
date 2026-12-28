import { fieldLabel } from "../../utils";
import { PlusIcon } from "./icons";
import { ToolbarSearch } from "./PageToolbar";

const LIMIT_OPTIONS = [10, 20, 50, 100];

type Props = {
    /** Id prefix shared with the results: `<name>-filter`, `<name>-list-results`. */
    name: "coin" | "market" | "chain";
    /** Returns only the results, the unit this form swaps. */
    url: string;
    /** Body event after a deletion that must reload the list. */
    deletedEvent: string;
    searchLabel: string;
    search: string;
    searchBy: string;
    searchByOptions: readonly string[];
    limit: number;
    addLabel: string;
    /** Id of the `<dialog>` the add button opens. */
    addDialog: string;
};

/** Search, page size and add button of the coin, exchange and chain lists. */
export const CatalogToolbar = (props: Props) => (
    <>
        <form
            id={`${props.name}-filter`}
            hx-get={props.url}
            hx-target={`#${props.name}-list-results`}
            /* Only the results are swapped, so the form stays untouched. */
            hx-swap="outerMorph"
            /* submit handles the pagination buttons; `input` covers both the
               text field and the <select>s. */
            hx-trigger={`submit, input delay:300ms, ${props.deletedEvent} from:body`}
            /* abort the in-flight request when a newer one starts */
            hx-sync="this:replace"
            hx-indicator={`#${props.name}-list-indicator`}
            class="flex min-w-0 flex-1 items-center gap-2"
        >
            <div class="join min-w-0 max-w-md flex-1">
                <ToolbarSearch
                    label={props.searchLabel}
                    value={props.search}
                    indicatorId={`${props.name}-list-indicator`}
                    class="join-item"
                />
                <label class="select select-sm join-item w-22 shrink-0 sm:w-32">
                    <span class="sr-only">Search by</span>
                    <select name="searchBy">
                        {props.searchByOptions.map((option) => (
                            <option
                                value={option}
                                selected={props.searchBy === option}
                                safe
                            >
                                {fieldLabel(option)}
                            </option>
                        ))}
                    </select>
                </label>
            </div>

            <label class="select select-sm w-22 shrink-0 sm:w-24">
                <span class="sr-only">Rows per page</span>
                <select name="limit">
                    {LIMIT_OPTIONS.map((option) => (
                        <option
                            value={option.toString()}
                            selected={props.limit === option}
                        >
                            {option} rows
                        </option>
                    ))}
                </select>
            </label>
        </form>

        <button
            type="button"
            class="btn btn-primary btn-sm shrink-0 max-sm:btn-square"
            onclick={`${props.addDialog}.showModal()`}
        >
            <PlusIcon />
            <span class="max-sm:sr-only" safe>
                {props.addLabel}
            </span>
        </button>
    </>
);
