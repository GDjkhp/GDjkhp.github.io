// Scroll-reveal + proximity-scale for card-like elements.
//
// createScrollAnimation(itemClass, stageClass) is safe to call repeatedly:
// calling it again for the same elements replaces their old trigger and
// listeners instead of stacking new ones on top.
//
// Why reveals used to get stuck hidden:
//  1. ScrollTrigger measures positions once. Lazy SVGs/images, fetched content
//     and display:none <-> block toggles move things afterwards, so a card
//     could be marked "already scrolled past" while sitting right on screen.
//  2. Every nav click / resize line created another trigger and another
//     mousemove listener for the same card, and their enter/leave tweens
//     fought each other (the last one to run left the card at opacity 0).
// Now: positions are re-measured whenever the layout changes, each card's
// visibility is re-synced after every measurement, and each card has exactly
// one trigger and one tween at a time.
(function () {
    const cards = new WeakMap();   // element -> { trigger, shown }  (shown: null | true | false)
    const tracked = new Set();     // elements that currently own a trigger
    const stages = new WeakMap();  // stage element -> { move, leave }
    let ready = false;
    let refreshTimer = null;

    function queueRefresh() {
        clearTimeout(refreshTimer);
        refreshTimer = setTimeout(() => ScrollTrigger.refresh(), 100);
    }

    function init() {
        if (ready) return;
        ready = true;
        gsap.registerPlugin(ScrollTrigger);

        // Re-measure whenever the page height changes (images, fetched cards, section toggles).
        if ("ResizeObserver" in window) {
            const ro = new ResizeObserver(queueRefresh);
            ro.observe(document.documentElement);
            if (document.body) ro.observe(document.body);
        }
        // Lazy images/SVGs that finish loading later (load events don't bubble, so capture).
        document.addEventListener("load", (e) => {
            if (e.target && e.target.tagName === "IMG") queueRefresh();
        }, true);
        window.addEventListener("load", queueRefresh);
        window.addEventListener("hashchange", queueRefresh);
    }

    function setupCard(el, index) {
        // Drop whatever this element had before (repeat calls must not stack).
        const prev = cards.get(el);
        if (prev && prev.trigger) prev.trigger.kill();
        const st = prev || { trigger: null, shown: null };
        cards.set(el, st);

        const fromRight = index % 2 === 0;                    // alternate sides
        const rotation = fromRight ? 15 : -15;
        const offset = () => (fromRight ? 1 : -1) * window.innerWidth;
        const rendered = () => el.getClientRects().length > 0; // false while display:none

        // side: +1 / -1 = which edge of the screen the card flies from/to
        const reveal = (side) => {
            st.shown = true;
            gsap.fromTo(el,
                { x: side * offset(), rotation: rotation, opacity: 0, scale: 0.8 },
                { x: 0, rotation: 0, opacity: 1, scale: 1, duration: 0.8, ease: "power2.out", overwrite: true });
        };
        const conceal = (side) => {
            st.shown = false;
            gsap.to(el,
                { x: side * offset(), rotation: rotation, opacity: 0, scale: 0.8, duration: 0.8, ease: "power2.in", overwrite: true });
        };
        const concealNow = (side) => {
            st.shown = false;
            gsap.killTweensOf(el);
            gsap.set(el, { x: side * offset(), rotation: rotation, opacity: 0, scale: 0.8 });
        };
        const guard = (fn) => (...args) => { if (rendered()) fn(...args); };

        // Where the card sits on the page WITHOUT its current transform. ScrollTrigger's
        // own "top bottom" / "bottom top" measure the transformed box, and a hidden card is
        // scaled to 0.8 and rotated, so a very tall card (e.g. the ~10,000px steam stats
        // SVG) measured ~1000px off and stayed hidden long after you scrolled to it.
        const pageTop = () => { let y = 0; for (let n = el; n; n = n.offsetParent) y += n.offsetTop; return y; };

        st.trigger = ScrollTrigger.create({
            trigger: el,
            start: () => pageTop() - window.innerHeight,   // card top meets viewport bottom
            end:   () => pageTop() + el.offsetHeight,      // card bottom meets viewport top
            onEnter:     guard(() => reveal(-1)),   // scrolling down, card comes in
            onLeave:     guard(() => conceal(1)),   // scrolling down, card goes out the top
            onEnterBack: guard(() => reveal(1)),    // scrolling up, card comes back
            onLeaveBack: guard(() => conceal(-1)),  // scrolling up, card goes out the bottom
            // Runs after every (re)measurement: fixes cards whose state no longer
            // matches where they actually are, e.g. after a layout shift.
            onRefresh: guard((self) => {
                if (self.isActive) {
                    if (st.shown !== true) reveal(-1);
                } else if (st.shown === true || (st.shown === null && self.progress === 1)) {
                    concealNow(self.progress === 1 ? 1 : -1);
                }
            })
        });
        tracked.add(el);
    }

    function setupProximity(itemClass, stage) {
        // Replace any earlier listeners for this stage.
        const old = stages.get(stage);
        if (old) {
            stage.removeEventListener("mousemove", old.move);
            stage.removeEventListener("mouseleave", old.leave);
        }

        const radius = 250;
        const maxScale = 1.25;
        const items = () => stage.getElementsByClassName(itemClass); // live: picks up late-added cards

        const move = (e) => {
            Array.from(items()).forEach((card) => {
                const st = cards.get(card);
                if (st && st.shown === false) return;  // hidden cards keep their hidden pose
                const r = card.getBoundingClientRect();
                if (r.bottom < 0 || r.top > window.innerHeight) return; // off screen
                const distance = Math.hypot(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2));
                const proximity = gsap.utils.clamp(0, 1, gsap.utils.mapRange(0, radius, 1, 0, distance));
                gsap.to(card, {
                    scale: 1 + (maxScale - 1) * proximity,
                    duration: 0.4,
                    ease: "power2.out",
                    overwrite: "auto"
                });
            });
        };
        const leave = () => {
            Array.from(items()).forEach((card) => {
                const st = cards.get(card);
                if (st && st.shown === false) return;
                gsap.to(card, { scale: 1, duration: 0.5, overwrite: "auto" });
            });
        };

        stage.addEventListener("mousemove", move);
        stage.addEventListener("mouseleave", leave);
        stages.set(stage, { move, leave });
    }

    window.createScrollAnimation = function (item, stage) {
        init();

        // Forget triggers for cards that were removed from the page (e.g. last.fm reload).
        tracked.forEach((el) => {
            if (!el.isConnected) {
                const st = cards.get(el);
                if (st && st.trigger) st.trigger.kill();
                cards.delete(el);
                tracked.delete(el);
            }
        });

        Array.from(document.getElementsByClassName(item)).forEach(setupCard);
        Array.from(document.getElementsByClassName(stage)).forEach((s) => setupProximity(item, s));

        // Measure again now that the cards exist and the right sections are displayed.
        queueRefresh();
    };
})();