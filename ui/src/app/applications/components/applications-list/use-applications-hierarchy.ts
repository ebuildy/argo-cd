import * as React from 'react';

import {AppsListPreferences} from '../../../shared/services';
import {useApplicationSetsList} from './application-sets-list-client';
import {buildHierarchy, Hierarchy, HierarchySettings, nodeKey} from './applications-hierarchy';
import {filterApplications, useWatchedApplications} from './applications-list-client';
import {AppsListSourceQuery, AppsListSourceResult} from './applications-list-source';
import {computeAppsListFacets, computeAppsListStats} from './applications-list-stats';

export interface AppsHierarchy extends Hierarchy {
    /** Keys of the nodes that match the filters and search, or null when there are none and everything shows. */
    matches: Set<string> | null;
}

export interface AppsHierarchyResult extends AppsListSourceResult {
    hierarchy: AppsHierarchy;
}

export interface AppsHierarchyQuery extends AppsListSourceQuery {
    settings?: HierarchySettings;
}

const NO_SETTINGS: HierarchySettings = {controllerNamespace: '', appLabelKey: '', trackingMethod: '', installationID: ''};

function isFiltering(pref: AppsListSourceQuery['pref'], appNamespace: string, hydratorEnabled: boolean) {
    const filters: (keyof AppsListPreferences)[] = [
        'projectsFilter',
        'syncFilter',
        'autoSyncFilter',
        'healthFilter',
        'operationFilter',
        'namespacesFilter',
        'clustersFilter',
        'reposFilter',
        'targetRevisionFilter',
        'labelsFilter',
        'annotationsFilter'
    ];
    return (
        !!pref.search || !!appNamespace || pref.showFavorites || (hydratorEnabled && pref.hydrationFilter?.length > 0) || filters.some(name => (pref[name] as string[])?.length > 0)
    );
}

/**
 * Loads every application and ApplicationSet the user can see and arranges them by who manages whom. The project,
 * namespace and favorites filters apply here rather than on the server, because the ancestors of a matching
 * application may not match themselves.
 */
export function useApplicationsHierarchy({pref, appNamespace, hydratorEnabled, settings = NO_SETTINGS}: AppsHierarchyQuery): AppsHierarchyResult {
    const {query, markRefreshing} = useWatchedApplications([], '');
    const {refetch} = query;
    // Without its ApplicationSets the hierarchy still works, with placeholders, so their failure isn't fatal.
    const {appSets, loading: appSetsLoading} = useApplicationSetsList();

    const applications = query.data?.items;
    const {controllerNamespace, appLabelKey, trackingMethod, installationID} = settings;
    const tree = React.useMemo(
        () => buildHierarchy(applications || [], appSets, {controllerNamespace, appLabelKey, trackingMethod, installationID}),
        [applications, appSets, controllerNamespace, appLabelKey, trackingMethod, installationID]
    );

    const derived = React.useMemo(() => {
        const inScope = (applications || []).filter(
            app => (!appNamespace || app.metadata.namespace === appNamespace) && (!pref.projectsFilter?.length || pref.projectsFilter.includes(app.spec.project))
        );
        const {filteredApps, filterResults} = filterApplications(inScope, pref, pref.search, pref.searchRegex, hydratorEnabled);
        return {
            hierarchy: {...tree, matches: isFiltering(pref, appNamespace, hydratorEnabled) ? new Set(filteredApps.map(nodeKey)) : null},
            rows: filteredApps,
            facets: computeAppsListFacets(filterResults),
            stats: computeAppsListStats(filteredApps),
            noApplications: tree.nodes.size === 0,
            searchSuggestions: applications || []
        };
    }, [tree, applications, pref, appNamespace, hydratorEnabled]);

    return {
        loading: (!applications && !query.isError) || appSetsLoading,
        failed: query.isError,
        retry: () => refetch(),
        markRefreshing,
        ...derived
    };
}
