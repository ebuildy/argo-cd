# Applications Hierarchy View

The hierarchy view of the applications list shows how your applications relate to each other when you use the
[app of apps pattern](../operator-manual/cluster-bootstrapping.md#app-of-apps-pattern-alternative). It draws all
applications and ApplicationSets as one graph, in the same style as the resource tree of an application.

To open it, select the **Hierarchy** icon in the view switcher at the top right of the applications list.

## Reading the graph

- Each application or ApplicationSet is connected to what manages it, on its left.
- ApplicationSets are connected to the applications they generate.
- Applications that neither manage nor are managed by another one are at the bottom.

Hover over an application or ApplicationSet to see its main details, and select it to open its details page. Use the **+** and **-** buttons to expand or collapse
one node, or all of them from the toolbar, which also has the zoom buttons. Drag the background to move the graph.

## Searching and filtering

With a search or filter, the graph shows the matching applications and everything that leads to them. The applications
and ApplicationSets that do not match themselves are dimmed.

## How parents are found

- The parent of a generated application is the ApplicationSet in its owner references.
- The parent of any other application or ApplicationSet is the application that manages it, according to the
  [resource tracking method](resource_tracking.md).

> [!NOTE]
> The view only uses applications and ApplicationSets that you have permission to view. If you cannot view the parent
> of an application, the application appears without a parent. If you cannot view an ApplicationSet, its applications
> are still connected to its name, which does not open a details page.

> [!NOTE]
> The view loads every application you have permission to view, even when a project filter is selected, because the
> parents of an application can be in other projects.
