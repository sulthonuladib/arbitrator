import { canAnimateCards } from "./card-view";

/** Long enough to follow by eye, and over before the next prices arrive. */
const DURATION = 200;

type Position = { x: number; y: number };

type Placed = {
    /** A resized list moves its cards at once, which is not worth showing. */
    width: number;
    cards: Map<HTMLElement, Position>;
};

/** Where each list's cards were after its last update. */
const lists = new WeakMap<Element, Placed>();

/**
 * Slide a list's cards from their last place to their current one, so a card
 * that changes rank can be followed. Call it once the cards are in order.
 */
export function glideCards(list: HTMLElement) {
    // Old places would send every card flying once this is on again.
    if (!canAnimateCards()) {
        lists.delete(list);

        return;
    }

    const last = lists.get(list);
    const width = list.clientWidth;
    const cards = new Map<HTMLElement, Position>();

    // Read everything before animating: mixing the two would lay out each time.
    // Offsets ignore running animations, unlike `getBoundingClientRect`.
    const { top } = list.getBoundingClientRect();
    const listTop = list.offsetTop;

    /** Whether a card at this offset shows on screen, even in part. */
    const onScreen = (card: HTMLElement, y: number) => {
        const start = top + y - listTop;

        return start < window.innerHeight && start + card.offsetHeight > 0;
    };

    const moves: Array<{ card: HTMLElement; x: number; y: number }> = [];

    for (const card of list.querySelectorAll<HTMLElement>(
        "[data-signal-node]",
    )) {
        // A card hidden by the filters has no place.
        if (card.style.display === "none") continue;

        const to = { x: card.offsetLeft, y: card.offsetTop };
        const from = last?.cards.get(card);
        cards.set(card, to);

        if (!from || last?.width !== width) continue;

        if (from.x === to.x && from.y === to.y) continue;

        if (onScreen(card, from.y) || onScreen(card, to.y))
            moves.push({ card, x: from.x - to.x, y: from.y - to.y });
    }

    lists.set(list, { width, cards });

    for (const { card, x, y } of moves) {
        card.animate(
            [{ transform: `translate(${x}px, ${y}px)` }, { transform: "none" }],
            { duration: DURATION, easing: "ease-out" },
        );
    }
}
