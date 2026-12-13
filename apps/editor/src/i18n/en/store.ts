// English messages: store (the pack store, sideloading and attributions, S3.8). Keys start with
// "store.".

export const store = {
  "store.title": "Pack store",
  "store.home": "Home",
  "store.close": "Close",
  "store.tabs": "Store contents",
  "store.tab.browse": "Browse",
  "store.tab.installed": "Installed",
  "store.search": "Search the store",
  "store.searchPlaceholder": "Search packs",
  "store.kind": "Kind",
  "store.kind.all": "Everything",
  "store.kind.effect": "Effects",
  "store.kind.generator": "Generators",
  "store.kind.transition": "Transitions",
  "store.kind.filter": "LUTs",
  "store.category": "Category",
  "store.category.all": "All categories",
  "store.sideload": "From your computer",

  "store.notConfigured":
    "No pack store is set up for this copy of Renderly. You can still install packs from a folder or a zip file.",
  "store.offline":
    "The store cannot be reached. These are the packs it listed when you last visited; installing waits until you are back online.",
  "store.problem": "The store's list of packs could not be read: {problem}",
  "store.empty": "No packs match.",
  "store.empty.store": "The store lists no packs.",
  "store.empty.installed":
    "No packs are installed yet. Install one from the store, or from a folder or a zip file.",

  "store.by": "by {author}",
  "store.state.available": "In the store",
  "store.state.downloading": "Installing…",
  "store.state.installed": "Installed",
  "store.state.installedVersion": "Version {version} installed",
  "store.state.update": "Update to {version}",
  "store.state.included": "Included with Renderly",
  "store.unreviewed": "Unreviewed",
  "store.unreviewed.why":
    "Installed from a folder or a file. The store did not review it, so check where it came from.",
  "store.used": "Used in this project",
  "store.yanked": "Withdrawn",
  "store.yanked.why": "Withdrawn from the store: {reason}",
  "store.yanked.noReason": "Withdrawn from the store.",
  "store.yanked.project":
    "{name} {version}, used in this project, was withdrawn from the store ({reason}). The project keeps its own copy and still renders it.",
  "store.back": "Back to the store",
  "store.open": "Open {name}",
  "store.uninstallNamed": "Uninstall {name}",

  "store.page.about": "About this pack",
  "store.page.licence": "Licence",
  "store.page.credit": "Credit line",
  "store.page.version": "Version",
  "store.page.size": "Download",
  "store.page.published": "Published",
  "store.page.id": "Pack id",
  "store.page.items": "In this pack",
  "store.page.versions": "Versions",
  "store.page.installVersion": "Install {version}",
  "store.page.notFound": "The store does not list a pack called “{id}”.",
  "store.page.previewOf": "Preview of {name}",

  "store.installed": "{name} installed.",
  "store.updated": "{name} updated. Clips keep the version they use until you update them.",
  "store.uninstalled": "{name} uninstalled. Projects that use it keep their own copy.",
  "store.sideloaded": "{name} installed. It is marked unreviewed.",
  "store.sideloadFailed": "That is not a pack Renderly can install: {problems}",

  "store.library.available": "In the store",
  "store.library.downloading": "Installing…",
  "store.library.install": "Install {name} from the store",

  "store.credits.title": "Attributions",
  "store.credits.intro":
    "Packs under licences such as CC BY 4.0 ask to be credited when your video uses them. Put these lines in your credits or description.",
  "store.credits.project": "Used in this project",
  "store.credits.installed": "Installed in this browser",
  "store.credits.none": "Nothing this project uses asks for credit.",
  "store.credits.noneInstalled": "No other installed pack asks for credit.",
  "store.credits.licence": "{licence}",
  "store.credits.copied": "Credits copied.",
  "store.credits.copyFailed":
    "The credits could not be copied. Select the text and copy it instead.",
  "store.credits.text": "Credits as text",
} as const;
