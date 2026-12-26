import type { ConveneMobileScope } from "@t3tools/contracts/conveneMobile";
import { StackActions, useNavigation } from "@react-navigation/native";
import { msg, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Menu } from "../../components/ui/Menu";

import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { useDebouncedValue } from "../../state/queries";
import type { SavedConveneAccount } from "../connection/conveneAccountStorage";
import {
  convenePlatformApi,
  PlatformError,
  PlatformFrame,
  PlatformGate,
  PlatformPager,
  platformAccountKey,
  usePlatformData,
} from "./PlatformScreen";
import { ConveneSegments } from "./ConveneSegments";
import { ConveneSheet } from "./ConveneSheet";
import { ConveneWorkflowStatus, WORKFLOW_LABELS } from "./ConveneWorkflowStatus";
import type { ConveneIssueFilter } from "./platformApi";

const STATUS_LABELS = {
  OPEN: msg({ context: "Convene issue state filter" })`Open`,
  CLOSED: msg({ context: "Convene issue state filter" })`Closed`,
  ALL: msg("All statuses"),
  ...WORKFLOW_LABELS,
};

type StatusChoice = keyof typeof STATUS_LABELS;
type ScopeKind = "PROJECT" | "MODULE";
type Scope = { project: ConveneMobileScope | null; module: ConveneMobileScope | null };
const EMPTY_SCOPE: Scope = { project: null, module: null };
const STATUS_OPTIONS = Object.keys(STATUS_LABELS) as StatusChoice[];

function issueFilter(choice: StatusChoice, responsible_only: boolean): ConveneIssueFilter {
  if (choice === "OPEN" || choice === "CLOSED" || choice === "ALL")
    return { state: choice, responsible_only };
  return { state: "ALL", workflow_status: choice, responsible_only };
}

export function ConveneIssues() {
  return (
    <PlatformGate workspace>
      {(account, authorize) => <MyIssues account={account} authorize={authorize} />}
    </PlatformGate>
  );
}

function MyIssues(props: { account: SavedConveneAccount; authorize: () => void }) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const [mine, setMine] = useState(true);
  const [status, setStatus] = useState<StatusChoice>("OPEN");
  const [scope, setScope] = useState<Scope>(EMPTY_SCOPE);
  const [showScope, setShowScope] = useState(false);
  const [page, setPage] = useState(1);
  const filter = issueFilter(status, mine);
  const api = convenePlatformApi(props.account);
  const issues = usePlatformData(
    JSON.stringify([mine, status, scope.project?.id, scope.module?.id, page]),
    () => api.issues(filter, scope.project?.id ?? null, scope.module?.id ?? null, page),
  );
  const applyScope = (next: Scope) => {
    setScope(next);
    setPage(1);
  };
  const selectView = (responsible: boolean) => {
    if (mine === responsible) return;
    setMine(responsible);
    applyScope(EMPTY_SCOPE);
  };
  const scopeLabel = [scope.project?.name, scope.module?.name].filter(Boolean).join(" / ");
  const scopeTitle = gt`Project and module`;
  const filters = (
    <>
      <View className="flex-row items-center gap-[6px]">
        <ConveneSegments
          options={[
            {
              value: "mine",
              label: gt({ context: "Convene issue scope filter, responsible issues" })`Mine`,
            },
            { value: "all", label: gt({ context: "Convene issue scope filter" })`All issues` },
          ]}
          selected={mine ? "mine" : "all"}
          onSelect={(value) => selectView(value === "mine")}
        />
        <View className="min-w-[48px] shrink">
          <Menu
            title={gt`Issue state`}
            accessibilityRole="button"
            accessibilityLabel={gt`Issue state, ${{ state: m(STATUS_LABELS[status]) }}`}
            actions={STATUS_OPTIONS.map((item) => ({
              id: item,
              title: m(STATUS_LABELS[item]),
              state: item === status ? "on" : "off",
            }))}
            onPressAction={({ nativeEvent }) => {
              const next = STATUS_OPTIONS.find((item) => item === nativeEvent.event);
              if (!next) return;
              setStatus(next);
              setPage(1);
            }}
          >
            <View className="min-h-[44px] flex-row items-center justify-center gap-1 px-2 android:min-h-[48px]">
              <Text numberOfLines={1} className="shrink text-sm text-foreground">
                {m(STATUS_LABELS[status])}
              </Text>
              <SymbolView name="chevron.down" size={11} tintColorClassName="accent-icon-muted" />
            </View>
          </Menu>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={scopeTitle}
          accessibilityState={{ selected: Boolean(scopeLabel) }}
          onPress={() => setShowScope(true)}
          className="size-[44px] items-center justify-center active:opacity-70 android:size-[48px]"
        >
          <SymbolView
            name={
              scopeLabel
                ? "line.3.horizontal.decrease.circle.fill"
                : "line.3.horizontal.decrease.circle"
            }
            size={20}
            tintColorClassName={scopeLabel ? "accent-primary" : "accent-icon-muted"}
          />
        </Pressable>
      </View>
      {!!scopeLabel && (
        <View className="flex-row items-center border-t border-border">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${scopeTitle}: ${scopeLabel}`}
            onPress={() => setShowScope(true)}
            className="min-h-[44px] min-w-0 flex-1 justify-center px-2 active:opacity-70 android:min-h-[48px]"
          >
            <Text className="text-sm text-primary-text" numberOfLines={1}>
              {scopeLabel}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Clear project and module filters`}
            onPress={() => applyScope(EMPTY_SCOPE)}
            className="size-[44px] items-center justify-center active:opacity-70 android:size-[48px]"
          >
            <SymbolView name="xmark.circle.fill" size={17} tintColorClassName="accent-icon-muted" />
          </Pressable>
        </View>
      )}
    </>
  );
  return (
    <>
      <PlatformFrame
        workspace
        compact
        filters={filters}
        loading={issues.loading}
        refresh={() => void issues.refresh()}
      >
        {issues.error !== undefined && (
          <PlatformError
            error={issues.error}
            retry={() => void issues.refresh()}
            authorize={props.authorize}
          />
        )}
        {issues.data?.items.length === 0 && (
          <Text className="py-3 text-foreground-muted">{gt`No issues match these filters.`}</Text>
        )}
        {issues.data && (
          <View>
            {issues.data.items.map((issue) => {
              const tagged = /^\[([^\]\n]{1,10})\]\s*(\S.*)$/.exec(issue.title);
              return (
                <Pressable
                  key={issue.id}
                  accessibilityLabel={[
                    `#${issue.number} ${issue.title}`,
                    issue.project_name,
                    issue.module_name,
                    m(WORKFLOW_LABELS[issue.workflow_status]),
                  ].join(", ")}
                  accessibilityRole="button"
                  className="min-h-[76px] justify-center gap-[8px] border-b border-border-subtle py-[14px] active:bg-subtle"
                  onPress={() =>
                    navigation.dispatch(
                      StackActions.push("ConveneIssue", {
                        resourceUri: issue.resource_uri,
                        accountKey: platformAccountKey(props.account),
                      }),
                    )
                  }
                >
                  <Text
                    numberOfLines={2}
                    className="font-t3-medium text-[16px] leading-[23px] text-foreground"
                  >
                    {tagged?.[2] ?? issue.title}
                  </Text>
                  <View className="flex-row items-center gap-[7px]">
                    {tagged && (
                      <View className="max-w-[30%] rounded-md bg-subtle px-[6px] py-[2px]">
                        <Text
                          numberOfLines={1}
                          className="font-t3-medium text-[12px] leading-[17px] text-foreground"
                        >
                          {tagged[1]}
                        </Text>
                      </View>
                    )}
                    <Text className="font-t3-medium text-[12px] leading-[17px] text-foreground-muted">
                      #{issue.number}
                    </Text>
                    <Text
                      numberOfLines={1}
                      className="min-w-0 flex-1 text-[12px] leading-[17px] text-foreground-muted"
                    >
                      {issue.project_name} / {issue.module_name}
                    </Text>
                    <ConveneWorkflowStatus status={issue.workflow_status} showDot />
                  </View>
                </Pressable>
              );
            })}
          </View>
        )}
        {issues.data && (
          <PlatformPager page={issues.data.page} pages={issues.data.total_pages} onPage={setPage} />
        )}
      </PlatformFrame>
      {showScope && (
        <ScopeSheet
          api={api}
          filter={filter}
          initial={scope}
          onClose={() => setShowScope(false)}
          onApply={(next) => {
            applyScope(next);
            setShowScope(false);
          }}
          authorize={props.authorize}
        />
      )}
    </>
  );
}

function ScopeSheet(props: {
  api: ReturnType<typeof convenePlatformApi>;
  filter: ConveneIssueFilter;
  initial: Scope;
  onClose: () => void;
  onApply: (scope: Scope) => void;
  authorize: () => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState(props.initial);
  const [kind, setKind] = useState<ScopeKind>("PROJECT");
  const selected = kind === "PROJECT" ? draft.project : draft.module;
  const project = kind === "MODULE" ? (draft.project?.id ?? null) : null;
  const selection = [draft.project?.name, draft.module?.name].filter(Boolean).join(" / ");
  return (
    <ConveneSheet title={gt`Project and module`} onClose={props.onClose}>
      <SheetScrollView keyboardShouldPersistTaps="handled" contentContainerClassName="px-4">
        <View className="mx-auto w-full max-w-[680px] gap-2">
          <View className="flex-row">
            <ConveneSegments
              options={[
                { value: "PROJECT", label: gt`Projects` },
                { value: "MODULE", label: gt`Modules` },
              ]}
              selected={kind}
              onSelect={setKind}
            />
          </View>
          <View className="flex-row items-center justify-between gap-2">
            <Text className="min-w-0 flex-1 text-sm text-foreground" numberOfLines={2}>
              {selection || gt`All projects and modules`}
            </Text>
            <Button label={gt`Reset`} tone="text" onPress={() => setDraft(EMPTY_SCOPE)} />
            <Button label={gt`Apply`} tone="primary" onPress={() => props.onApply(draft)} />
          </View>
          <ScopePicker
            key={JSON.stringify([kind, project])}
            api={props.api}
            filter={props.filter}
            kind={kind}
            project={project}
            selected={selected?.id ?? null}
            onSelect={(option) => {
              if (kind === "PROJECT") {
                if (option?.id !== draft.project?.id) setDraft({ project: option, module: null });
              } else {
                setDraft({ ...draft, module: option });
              }
            }}
            authorize={props.authorize}
          />
        </View>
      </SheetScrollView>
    </ConveneSheet>
  );
}

function ScopePicker(props: {
  api: ReturnType<typeof convenePlatformApi>;
  filter: ConveneIssueFilter;
  kind: ScopeKind;
  project: string | null;
  selected: string | null;
  onSelect: (scope: ConveneMobileScope | null) => void;
  authorize: () => void;
}) {
  const gt = useGT();
  const { colors } = useControlTheme();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const query = useDebouncedValue(search.trim(), 200);
  const scopes = usePlatformData(JSON.stringify([props.filter, props.project, query, page]), () =>
    props.api.scopes(props.filter, props.kind, props.project, query, page),
  );
  const searchLabel = props.kind === "PROJECT" ? gt`Search projects` : gt`Search modules`;
  return (
    <>
      <TextInput
        className="min-h-[44px] rounded-lg bg-subtle px-3 text-foreground android:min-h-[48px]"
        accessibilityLabel={searchLabel}
        placeholder={searchLabel}
        placeholderTextColor={colors["--color-foreground-muted"]}
        value={search}
        onChangeText={(value) => {
          setSearch(value);
          setPage(1);
        }}
      />
      <ScopeOption
        label={props.kind === "PROJECT" ? gt`All projects` : gt`All modules`}
        selected={props.selected === null}
        onPress={() => props.onSelect(null)}
      />
      {scopes.error !== undefined && (
        <PlatformError
          error={scopes.error}
          retry={() => void scopes.refresh()}
          authorize={props.authorize}
        />
      )}
      {scopes.data?.items.length === 0 && (
        <Text className="text-foreground-muted">{gt`No matching options.`}</Text>
      )}
      {scopes.data?.items.map((option) => (
        <ScopeOption
          key={option.id}
          label={option.name}
          path={option.path}
          selected={option.id === props.selected}
          onPress={() => props.onSelect(option)}
        />
      ))}
      {scopes.data && (
        <PlatformPager page={scopes.data.page} pages={scopes.data.total_pages} onPage={setPage} />
      )}
    </>
  );
}

function ScopeOption(props: {
  label: string;
  path?: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: props.selected }}
      onPress={props.onPress}
      className="min-h-[44px] flex-row items-center gap-2 border-b border-border active:opacity-70 android:min-h-[48px]"
    >
      <View className="min-w-0 flex-1">
        <Text className="font-t3-semibold text-foreground" numberOfLines={1}>
          {props.label}
        </Text>
        {props.path && (
          <Text className="text-sm text-foreground-muted" numberOfLines={1}>
            {props.path}
          </Text>
        )}
      </View>
      {props.selected && (
        <SymbolView name="checkmark" size={16} tintColorClassName="accent-primary" />
      )}
    </Pressable>
  );
}
