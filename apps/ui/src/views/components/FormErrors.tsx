import type { ValidationMessage } from "../../utils";

export const FormErrorRegion = ({ id }: { id: string }) => (
    <div
        id={id}
        role="alert"
        aria-live="polite"
        class="empty:hidden alert alert-error alert-soft text-sm"
    />
);

/** The server-side error body swapped into a `FormErrorRegion`. */
export const ValidationErrorList = ({
    messages,
}: {
    messages: ValidationMessage[];
}) => (
    <ul class="list-inside list-disc">
        {messages.map(({ field, message }) => (
            <li data-validation-field={field} safe>
                {message}
            </li>
        ))}
    </ul>
);

export function ariaInvalidHandler(): string {
    return [
        `const fields = (event.detail && event.detail.fields) || [];`,
        `this.querySelectorAll("input[name],select[name],textarea[name]").forEach((el) => {`,
        `el.setAttribute("aria-invalid", String(fields.includes(el.name)));`,
        `el.classList.toggle(el.tagName==='SELECT'?'select-error':'input-error', fields.includes(el.name));`,
        `});`,
        `this.querySelectorAll('[data-field-error]').forEach((el)=>{const item=Array.from(this.querySelectorAll('[data-validation-field]')).find((item)=>item.dataset.validationField===el.dataset.fieldError);el.textContent=item?.textContent||'';el.hidden=!item;});`,
        `this.querySelector('[aria-invalid=true]')?.focus();`,
    ].join("");
}
