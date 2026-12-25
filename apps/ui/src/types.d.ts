declare namespace JSX {
    interface HtmlTag {
        classes?: string;
    }

    interface IntrinsicElements {
        "hx-partial": JSX.HtmlTag;
    }
}
