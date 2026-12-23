import { useState } from 'react';
import { Trash2, ChevronRight, ChevronDown, CheckCircle2, Circle } from 'lucide-react';
import { ManagedRepository as Repository, Repository as JobRepository } from '@pbcm/shared';
import { ActionButton, FormField, cn, FOCUS_RING, FieldLabel } from '@stefgo/react-ui-components';

/** What the panel shows -- of a job's own copy or of a managed repository, whose empty columns are null. */
type RepositoryDetails = Pick<Repository, 'baseUrl' | 'datastore' | 'username' | 'fingerprint' | 'tokenname'>;

const RepositoryInfo = ({ repo }: { repo: RepositoryDetails }) => (
    <div className="px-12 py-3 bg-app-bg text-xs space-y-2 border-t border-border">
        <div className="grid grid-cols-[80px_1fr] gap-2">
            <span className="text-text-muted">Base URL:</span>
            <span className="text-text-primary break-all">{repo.baseUrl}</span>
        </div>
        <div className="grid grid-cols-[80px_1fr] gap-2">
            <span className="text-text-muted">Datastore:</span>
            <span className="text-text-primary">{repo.datastore}</span>
        </div>
        <div className="grid grid-cols-[80px_1fr] gap-2">
            <span className="text-text-muted">Username:</span>
            <span className="text-text-primary">{repo.username}</span>
        </div>
        {repo.tokenname && (
            <div className="grid grid-cols-[80px_1fr] gap-2">
                <span className="text-text-muted">Token Name:</span>
                <span className="text-text-primary">{repo.tokenname}</span>
            </div>
        )}
    </div>
);

interface JobRepositorySelectProps {
    repositories: Repository[];
    selectedRepository: JobRepository | null;
    onSelect: (repo: JobRepository | null) => void;
    isSelecting: boolean;
    onSetIsSelecting: (val: boolean) => void;
    label?: string;
    /** Why the selection as it stands is not enough. Shown under the card, not in the list. */
    error?: string;
}

export const JobRepositorySelect = ({
    repositories,
    selectedRepository,
    onSelect,
    isSelecting,
    onSetIsSelecting,
    label = 'Repository',
    error,
}: JobRepositorySelectProps) => {
    const [expandedRepoId, setExpandedRepoId] = useState<string | number | null>(null);
    const [isSelectedRepoExpanded, setIsSelectedRepoExpanded] = useState(false);

    const handleSelect = (repo: Repository) => {
        onSelect({
            // Carried into the job so the server can tell which managed repository this
            // copy came from — on save it takes the current values from there.
            repositoryId: String(repo.id),
            baseUrl: repo.baseUrl,
            datastore: repo.datastore,
            // `?? undefined`: an empty column arrives as null, and a job's repository
            // carries the key or leaves it out -- the server refuses a null there.
            fingerprint: repo.fingerprint ?? undefined,
            username: repo.username,
            tokenname: repo.tokenname ?? undefined,
            // Not known here: the server fills it in from the repository on save.
            secret: ''
        });
        onSetIsSelecting(false);
    };

    const toggleExpand = (e: React.MouseEvent, id: string | number) => {
        e.stopPropagation();
        setExpandedRepoId(expandedRepoId === id ? null : id);
    };

    const isCurrentRepo = (repo: Repository) => {
        // By id: the job's copy may be behind the repository, and two repositories may
        // differ in nothing but the token.
        if (selectedRepository?.repositoryId) return selectedRepository.repositoryId === repo.id;
        return selectedRepository?.baseUrl === repo.baseUrl &&
            selectedRepository?.datastore === repo.datastore &&
            selectedRepository?.username === repo.username;
    };

    if (isSelecting) {
        return (
            <div className="space-y-1">
                <div className="flex items-center justify-between">
                    <FieldLabel className="mb-0 ml-0">Select Repository</FieldLabel>
                    <button
                        onClick={() => onSetIsSelecting(false)}
                        className={cn('text-xs text-primary font-bold hover:underline rounded-sm', FOCUS_RING)}
                    >
                        Back
                    </button>
                </div>

                <div className="divide-y divide-border border border-border rounded-lg overflow-hidden transition-all">
                    {repositories.map(repo => (
                        <div key={repo.id} className="flex flex-col">
                            <div
                                onClick={() => handleSelect(repo)}
                                className="px-4 py-3 flex items-center justify-between hover:bg-hover cursor-pointer transition-colors"
                            >
                                <div className="flex items-center gap-3 overflow-hidden">
                                    <ActionButton
                                        icon={expandedRepoId === repo.id ? ChevronDown : ChevronRight}
                                        size="sm"
                                        tooltip={expandedRepoId === repo.id ? 'Collapse' : 'Expand'}
                                        onClick={(e) => toggleExpand(e, repo.id)}
                                    />

                                    <div className="flex items-center gap-2 overflow-hidden">
                                        {isCurrentRepo(repo) ? (
                                            <CheckCircle2 size={18} className="text-primary flex-shrink-0 animate-pulse-soft" />
                                        ) : (
                                            <Circle size={18} className="text-border flex-shrink-0" />
                                        )}
                                        <div className="font-medium text-sm text-text-primary truncate">
                                            {repo.username}@{repo.baseUrl}:{repo.datastore}
                                        </div>
                                    </div>
                                </div>
                            </div>

                            {expandedRepoId === repo.id && (
                                <RepositoryInfo repo={repo} />
                            )}
                        </div>
                    ))}
                    {repositories.length === 0 && (
                        <div className="p-8 text-center text-sm text-text-muted">
                            No repositories configured.
                        </div>
                    )}
                </div>
            </div>
        );
    } else {
        return (
            <div className="space-y-1">
                <div className="flex justify-between items-center">
                    <FieldLabel required className="mb-0 ml-0">{label}</FieldLabel>
                    <button onClick={() => onSetIsSelecting(true)} className={cn('text-xs text-primary font-bold hover:underline flex items-center gap-1 transition-colors rounded-sm', FOCUS_RING)}>
                        {selectedRepository ? 'Change Repository' : 'Set Repository'}
                    </button>
                </div>

                {/* No label of its own: the header above carries it, with the action beside it. */}
                <FormField error={error}>
                    {({ describedBy }) => (
                <div aria-describedby={describedBy} className="flex-1 border border-border rounded-lg bg-app-bg overflow-y-auto p-2 space-y-2">
                    {selectedRepository ? (
                        <div className="bg-card border border-border rounded overflow-hidden transition-all">
                            <div className="flex flex-col">
                                <div className="px-3 py-2 flex justify-between items-center gap-2">
                                    <div className="flex items-center gap-2 overflow-hidden">
                                        <ActionButton
                                            icon={isSelectedRepoExpanded ? ChevronDown : ChevronRight}
                                            size="sm"
                                            tooltip={isSelectedRepoExpanded ? 'Collapse' : 'Expand'}
                                            onClick={() => setIsSelectedRepoExpanded(!isSelectedRepoExpanded)}
                                        />
                                        <div className="text-sm text-text-primary truncate font-mono tracking-tight opacity-90">
                                            {selectedRepository.username}@{selectedRepository.baseUrl}:{selectedRepository.datastore}
                                        </div>
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <ActionButton
                                            icon={Trash2}
                                            size="sm"
                                            color="orange"
                                            tooltip="Clear Selection"
                                            onClick={() => onSelect(null)}
                                        />
                                    </div>
                                </div>

                                {isSelectedRepoExpanded && (
                                    <RepositoryInfo repo={selectedRepository} />
                                )}
                            </div>
                        </div>
                    ) : (
                        <div className="px-1 py-2 text-md text-text-muted">No repository selected</div>
                    )}
                </div>
                    )}
                </FormField>
            </div>
        );
    }
};
