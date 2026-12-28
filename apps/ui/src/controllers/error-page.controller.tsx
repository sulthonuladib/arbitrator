import { Elysia } from "elysia";

import { BaseLayout } from "../helpers/BaseLayout";
import { htmx } from "../plugins/htmx";
import { PageHeading } from "../views/components/PageHeading";
import { PageToolbar } from "../views/components/PageToolbar";
import { InternalServerErrorPage, NotFoundPage } from "../views/pages/Error";

export const ErrorPageController = new Elysia({
    name: "error-page",
    tags: ["errors"],
})
    .use(htmx())
    .get("/not-found", async ({ hx }) => {
        if (hx.isHTMX) {
            return (
                <>
                    <PageHeading heading="Not Found" oob />
                    <PageToolbar oob />
                    <NotFoundPage />
                </>
            );
        }

        return (
            <BaseLayout title="Not Found" heading="Not Found">
                <NotFoundPage />
            </BaseLayout>
        );
    })
    .get("/internal-server-error", async ({ hx }) => {
        if (hx.isHTMX) {
            return (
                <>
                    <PageHeading heading="Internal Server Error" oob />
                    <PageToolbar oob />
                    <InternalServerErrorPage />
                </>
            );
        }

        return (
            <BaseLayout
                title="Internal Server Error"
                heading="Internal Server Error"
            >
                <InternalServerErrorPage />
            </BaseLayout>
        );
    });
