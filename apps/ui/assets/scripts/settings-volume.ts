const AMOUNT_INPUT = "input[data-rupiah-input]";

function digitsOnly(value: string): string {
    return value.replace(/\D/g, "");
}

function formatDigits(digits: string): string {
    return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

function caretAfterDigits(value: string, count: number): number {
    if (count <= 0) return 0;

    let seen = 0;

    for (let index = 0; index < value.length; index += 1) {
        if (/\d/.test(value[index]!)) seen += 1;

        if (seen >= count) return index + 1;
    }

    return value.length;
}

function isAmountInput(target: EventTarget | null): target is HTMLInputElement {
    return target instanceof HTMLInputElement && target.matches(AMOUNT_INPUT);
}

document.addEventListener("input", (event) => {
    if (!isAmountInput(event.target)) return;

    const input = event.target;
    const caret = input.selectionStart ?? input.value.length;
    const digitsBeforeCaret = digitsOnly(input.value.slice(0, caret)).length;
    const digits = digitsOnly(input.value).replace(/^0+(?=\d)/, "");

    input.value = digits === "" ? "" : formatDigits(digits);

    if (document.activeElement !== input) return;

    const position = caretAfterDigits(input.value, digitsBeforeCaret);

    input.setSelectionRange(position, position);
});
