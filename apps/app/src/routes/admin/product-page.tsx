import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { BrandLogo } from "~/components/brand";
import { Card, Field, PageHeader, useAction } from "~/components/kit";
import { AudienceLabels } from "~/components/product-gallery";
import { ProductImagesField } from "~/components/product-images-field";
import { RichText } from "~/components/rich-text";
import { RichTextField } from "~/components/rich-text-field";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  ABOUT_MAX,
  AUDIENCE_MAX,
  AUDIENCES_MAX,
  parseAudiences,
  type ProductImage,
  TAGLINE_MAX,
} from "~/lib/product-page";
import { updateSettingsFn } from "~/server/fns/admin";
import { getProductPageFn } from "~/server/fns/product-page";

export const Route = createFileRoute("/admin/product-page")({
  loader: () => getProductPageFn(),
  component: ProductPageSettings,
});

function ProductPageSettings() {
  const t = useTranslations("productPage");
  const ts = useTranslations("settings");
  const tc = useTranslations("common");
  const data = Route.useLoaderData();
  const { run, pending } = useAction();
  const [tagline, setTagline] = useState(data.tagline);
  const [about, setAbout] = useState(data.about);
  const [audiences, setAudiences] = useState(data.audiences.join(", "));
  const labels = parseAudiences(audiences);

  return (
    <>
      <PageHeader
        title={t("title")}
        description={data.isOwner ? t("description") : ts("ownerOnly")}
      />
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,380px)]">
        <div className="grid min-w-0 gap-4">
          <Card title={t("imagesTitle")}>
            <p className="-mt-2 mb-4 text-sm text-muted-foreground">{t("imagesHint")}</p>
            <ProductImagesField
              images={data.images}
              run={run}
              pending={pending}
              disabled={!data.isOwner}
            />
          </Card>
          <Card title={t("textTitle")}>
            <form
              className="grid grid-cols-[minmax(0,1fr)] gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                void run(
                  () =>
                    updateSettingsFn({
                      data: {
                        tagline: tagline.trim() || null,
                        about: about.trim() || null,
                        audiences: labels,
                      },
                    }),
                  tc("saved"),
                );
              }}
            >
              <Field
                label={t("tagline")}
                hint={t("taglineHint", { max: TAGLINE_MAX })}
                htmlFor="product-tagline"
              >
                <Input
                  id="product-tagline"
                  maxLength={TAGLINE_MAX}
                  disabled={!data.isOwner}
                  placeholder={t("taglinePlaceholder")}
                  value={tagline}
                  onChange={(event) => setTagline(event.target.value)}
                />
              </Field>
              <Field label={ts("about")} hint={t("aboutHint")} htmlFor="product-about">
                <RichTextField
                  id="product-about"
                  maxLength={ABOUT_MAX}
                  disabled={!data.isOwner}
                  placeholder={t("aboutPlaceholder")}
                  value={about}
                  onChange={setAbout}
                />
              </Field>
              <Field
                label={t("audiences")}
                hint={t("audiencesHint", { max: AUDIENCES_MAX })}
                htmlFor="product-audiences"
              >
                <Input
                  id="product-audiences"
                  maxLength={(AUDIENCE_MAX + 2) * AUDIENCES_MAX}
                  disabled={!data.isOwner}
                  placeholder={t("audiencesPlaceholder")}
                  value={audiences}
                  onChange={(event) => setAudiences(event.target.value)}
                />
              </Field>
              <div className="flex justify-end">
                <Button type="submit" loading={pending} disabled={!data.isOwner}>
                  {ts("saveSettings")}
                </Button>
              </div>
            </form>
          </Card>
        </div>
        <Preview
          name={data.name}
          logoUrl={data.logoUrl}
          cover={data.images[0]}
          tagline={tagline.trim()}
          about={about}
          audiences={labels}
        />
      </div>
    </>
  );
}

/** What is typed, laid out as readers see it. */
function Preview(props: {
  name: string;
  logoUrl: string | null;
  cover: ProductImage | undefined;
  tagline: string;
  about: string;
  audiences: string[];
}) {
  const t = useTranslations("productPage");
  return (
    <Card title={t("previewTitle")} className="lg:sticky lg:top-6">
      <div className="grid gap-4">
        <div className="flex items-center gap-3">
          {props.logoUrl ? (
            <BrandLogo
              src={props.logoUrl}
              fallbackName={props.name}
              className="size-11 flex-none rounded-lg object-contain"
            />
          ) : null}
          <div className="min-w-0">
            <p className="type-section wrap-anywhere">{props.name}</p>
            <p className="text-sm text-muted-foreground">
              {props.tagline || t("taglinePlaceholder")}
            </p>
          </div>
        </div>
        {props.cover ? (
          <img src={props.cover.url} alt="" className="w-full rounded-lg border" />
        ) : (
          <div className="flex aspect-[5/3] items-center justify-center rounded-lg border border-dashed text-xs text-muted-foreground">
            {t("previewNoCover")}
          </div>
        )}
        {props.about.trim() ? (
          <RichText source={props.about} className="text-muted-foreground" />
        ) : (
          <p className="text-sm text-muted-foreground">{t("previewNoAbout")}</p>
        )}
        <AudienceLabels labels={props.audiences} />
        <p className="border-t pt-3 text-xs text-muted-foreground">
          {t.rich("nameNote", {
            link: (chunks) => (
              <Link to="/admin/settings" className="underline underline-offset-4">
                {chunks}
              </Link>
            ),
          })}
        </p>
      </div>
    </Card>
  );
}
