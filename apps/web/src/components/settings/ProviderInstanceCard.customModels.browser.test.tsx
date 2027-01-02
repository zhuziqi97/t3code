import "~/index.css";
import { render } from "../../../test/render";

import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ServerProviderModel } from "@t3tools/contracts/server";
import { readInstanceCustomModels } from "@t3tools/client-runtime/custom-model-editor";
import { providerModelsForDisplay } from "@t3tools/client-runtime/provider-models";
import { page } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import { ProviderModelsSection } from "./ProviderModelsSection";

it("shows the Antigravity account catalog without offering to add an unlisted model", async () => {
  const driver = ProviderDriverKind.make("antigravity");
  const instance = { driver, config: { customModels: ["manual-model"] } };
  const nativeModel: ServerProviderModel = {
    slug: "catalog-model",
    name: "Account catalog model",
    isCustom: false,
    capabilities: { optionDescriptors: [] },
  };
  const customModels = readInstanceCustomModels(instance);
  const save = vi.fn();

  await using screen = await render(
    <ProviderModelsSection
      instanceId={ProviderInstanceId.make("antigravity_work")}
      driverKind={driver}
      models={providerModelsForDisplay([nativeModel], customModels)}
      customModels={customModels}
      canManageCustomModels
      onChange={save}
      hiddenModels={[]}
      favoriteModels={[]}
      modelOrder={[]}
      onHiddenModelsChange={() => undefined}
      onFavoriteModelsChange={() => undefined}
      onToggleFavorite={() => {}}
      onModelOrderChange={() => undefined}
    />,
  );

  await expect.element(screen.getByText(nativeModel.name)).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Add custom model" }))
    .not.toBeInTheDocument();
  await expect.element(page.getByText("manual-model")).not.toBeInTheDocument();
  expect(save).not.toHaveBeenCalled();
});
