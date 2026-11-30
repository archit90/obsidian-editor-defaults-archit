// The one dialog of the vault setup: before "Reload from file" installs or removes plugins, it asks. Apply and
// install / Apply the settings only / Cancel.
import { App, Modal, Setting } from "obsidian";

export type SetupChoice = "apply" | "values" | "cancel";

export interface SetupAsk {
  install: string[];
  uninstall: string[];
  filePath: string;
}

const MAX_LISTED = 12;

export class SetupModal extends Modal {
  private choice: SetupChoice = "cancel";
  private done: ((c: SetupChoice) => void) | null = null;

  constructor(
    app: App,
    private ask: SetupAsk,
  ) {
    super(app);
  }

  /** Opens the dialog; resolves with the choice ("cancel" when it's closed some other way). */
  choose(): Promise<SetupChoice> {
    return new Promise(resolve => {
      this.done = resolve;
      this.open();
    });
  }

  override onOpen() {
    const { contentEl, ask } = this;
    this.setTitle("Reload the settings file");
    contentEl.createEl("p", { text: `Applying ${ask.filePath} to this vault also changes its plugins.` });
    const section = (title: string, items: string[]) => {
      if (!items.length) return;
      contentEl.createEl("p", { text: title });
      const ul = contentEl.createEl("ul");
      for (const i of items.slice(0, MAX_LISTED)) ul.createEl("li", { text: i });
      if (items.length > MAX_LISTED) ul.createEl("li", { text: `and ${items.length - MAX_LISTED} more` });
    };
    section("Plugins to install (from their GitHub releases):", ask.install);
    section("Plugins to remove:", ask.uninstall);
    const both = ask.install.length && ask.uninstall.length;
    new Setting(contentEl)
      .addButton(b =>
        b
          .setButtonText(
            both ? "Apply, install and remove" : ask.install.length ? "Apply and install" : "Apply and remove",
          )
          .setCta()
          .onClick(() => this.pick("apply")),
      )
      .addButton(b => b.setButtonText("Apply the settings only").onClick(() => this.pick("values")))
      .addButton(b => b.setButtonText("Cancel").onClick(() => this.pick("cancel")));
  }

  private pick(c: SetupChoice) {
    this.choice = c;
    this.close();
  }

  override onClose() {
    this.contentEl.empty();
    this.done?.(this.choice);
    this.done = null;
  }
}
