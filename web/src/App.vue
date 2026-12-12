<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { request } from './api/kt.js'
import CanvasActions from './components/CanvasActions.vue'
import ChannelDialog from './components/ChannelDialog.vue'
import GlobalSettingsDialog from './components/GlobalSettingsDialog.vue'
import GraphCanvas from './components/GraphCanvas.vue'
import NodeChat from './components/NodeChat.vue'
import SubagentSelector from './components/SubagentSelector.vue'
import TrajectoryView from './components/TrajectoryView.vue'
import ProjectDialog from './components/ProjectDialog.vue'
import ResumeDialog from './components/ResumeDialog.vue'
import SettingsDialog from './components/SettingsDialog.vue'
import StartDialog from './components/StartDialog.vue'
import UiIcon from './components/UiIcon.vue'
import { createWorkspace } from './stores/workspace.js'
import { createChat, reconnectSocket } from './stores/chat.js'
import { createTrajectory } from './stores/trajectory.js'

const workspace = createWorkspace()
const { state, project, graph, session } = workspace
const mode = ref(null)
const globalSettingsButton = ref()
const resumeTarget = ref(null)
const busy = ref(null)
const actionError = ref('')
const focus = ref(null)
const activity = ref(null)
const canvas = ref()
const canvasActions = ref()
const addPosition = ref(null)
const settingsTarget = ref(null)
const settingsCreature = computed(() => graph.value?.creatures.find(item => item.creature_id === settingsTarget.value))
let stopGraphSocket
let refreshTimer
let activityTimer
const trajectory = createTrajectory(graph)
const chat = createChat(graph, channel => {
  activity.value = channel
  clearTimeout(activityTimer)
  activityTimer = setTimeout(() => { activity.value = null }, 550)
}, (key, frame, connection) => trajectory.record(key, frame, connection))
const toasts = computed(() => chat.toasts.filter(toast => toast.graphId === graph.value?.graph_id))
const focusedChannel = computed(() => focus.value?.startsWith('channel:'))
const focusedNode = computed(() => {
  if (!focus.value || !graph.value) return null
  return focusedChannel.value
    ? graph.value.channels.find(item => item.name === focus.value.slice(8))
    : graph.value.creatures.find(item => item.creature_id === focus.value.slice(9))
})
const focusedState = computed(() => focusedNode.value ? chat.forNode(focus.value) : null)
const focusedMode = computed(() => focusedState.value?.mode || 'chat')
const noop = async () => false
// A selected sub-agent run replaces the chat and the trajectory with its own; the footer keeps the parent's jobs.
const focusedRuns = computed(() => focusedNode.value && !focusedChannel.value ? chat.subagentRuns(focus.value) : [])
const focusedSubagent = computed(() => focusedRuns.value.length ? focusedState.value.selectedSubagent || null : null)
const focusedView = computed(() => focusedSubagent.value ? chat.subagentView(focus.value, focusedSubagent.value) : focusedState.value)
const focusedTrajectory = computed(() => {
  if (!focusedSubagent.value) return trajectory.forNode(focus.value)
  const run = focusedRuns.value.find(item => item.jobId === focusedSubagent.value)
  return trajectory.forSubagent(focus.value, focusedSubagent.value, focusedView.value.raw, run?.state)
})
const members = computed(() => {
  if (!focusedChannel.value || !focusedNode.value) return []
  const channel = focusedNode.value.name
  return graph.value.creatures.flatMap(node => {
    const listens = node.listen_channels?.includes(channel)
    const sends = node.send_channels?.includes(channel)
    return listens || sends ? [`${node.name} (${[sends && 'sends', listens && 'listens'].filter(Boolean).join(', ')})`] : []
  })
})
const focusedDetail = computed(() => {
  if (!focusedChannel.value || !focusedNode.value) return ''
  return [focusedNode.value.description, members.value.join(' · ') || 'No members connected'].filter(Boolean).join(' · ')
})

function refreshSoon() {
  if (refreshTimer) return
  refreshTimer = setTimeout(() => {
    refreshTimer = null
    void workspace.refresh()
  }, 120)
}

function onKeydown(event) {
  if (event.key !== 'Escape' || event.defaultPrevented || !focus.value || document.querySelector('dialog[open]')) return
  focus.value = null
}

// The same toggle the card header carries: one trajectory icon that switches between chat and trajectory.
function toggleTrajectory() {
  if (focusedState.value) chat.setMode(focus.value, focusedMode.value === 'trajectory' ? 'chat' : 'trajectory')
}

onMounted(() => {
  void workspace.refresh()
  stopGraphSocket = reconnectSocket('/ws/runtime/graph', frame => {
    if (!['channel_message', 'subscribed'].includes(frame.type)) refreshSoon()
  })
  window.addEventListener('keydown', onKeydown)
})
onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown)
  stopGraphSocket?.()
  chat.close()
  clearTimeout(refreshTimer)
  clearTimeout(activityTimer)
})
watch(() => state.graphId, () => {
  if (!focusedNode.value) focus.value = null
  activity.value = null
})
watch(focusedNode, value => { if (!value) focus.value = null })

function addCreature(point = null) {
  addPosition.value = point
  mode.value = 'add'
}

function configure(key) {
  settingsTarget.value = key.slice(9)
  mode.value = 'settings'
}

function closeGlobalSettings() {
  mode.value = null
  nextTick(() => globalSettingsButton.value?.focus())
}

async function restartWithSettings() {
  try {
    const result = await request('/api/workbench/copy-setup', {
      method: 'POST', body: { graph_id: state.graphId, project_id: state.projectId, apply_pending_roles: true },
    })
    await started(result)
  } catch (error) {
    actionError.value = error.message
    mode.value = null
  }
}

const collapsedKey = 'terrarium-workbench.collapsed-projects'
const collapsed = ref(new Set())
try { collapsed.value = new Set(JSON.parse(localStorage.getItem(collapsedKey) || '[]')) } catch { /* Ignore invalid preferences. */ }
const projectGroups = computed(() => {
  const groups = state.projects.map(item => ({
    ...item, sessions: state.sessions.filter(row => row.project?.id === item.id),
  }))
  const unassigned = state.sessions.filter(row => !row.project)
  if (unassigned.length) groups.push({ id: null, name: 'Unassigned', sessions: unassigned })
  return groups
})

function toggleProject(id) {
  if (collapsed.value.has(id)) collapsed.value.delete(id)
  else collapsed.value.add(id)
  try { localStorage.setItem(collapsedKey, JSON.stringify([...collapsed.value])) } catch { /* Keep in memory. */ }
}

function chooseProject(id) {
  state.projectId = id
  state.graphId = null
  state.draft = false
}

function startDraft(id) {
  workspace.blank(id)
  mode.value = null
}

async function started(result, point = mode.value === 'add' ? addPosition.value : null) {
  const isNew = state.graphId !== result.session_id
  mode.value = null
  addPosition.value = null
  await workspace.openGraph(result.session_id)
  if (isNew && collapsed.value.has(state.projectId)) toggleProject(state.projectId)
  if (point && result.creature_id) {
    state.selectedCreature = result.creature_id
    await nextTick()
    canvas.value?.savePosition(`creature:${result.creature_id}`, point)
  }
}

async function removed({ graphId, lastCreature, projectId, nodeId }) {
  if (state.graphId === graphId) canvas.value?.forgetNode(nodeId)
  await workspace.refresh()
  chat.forgetNode(nodeId, graphId)
  if (lastCreature && !state.graphId && state.projectId === projectId) workspace.blank(projectId)
}

function openSession(row) {
  actionError.value = ''
  if (row.is_live) {
    workspace.show(row)
    return
  }
  resumeTarget.value = row
  mode.value = 'resume'
}

async function resumeSession(row) {
  const result = await request(`/api/sessions/${encodeURIComponent(row.saved_name)}/resume`, {
    method: 'POST', body: {},
  })
  await workspace.openGraph(result.instance_id)
}

async function stopSession() {
  if (busy.value || !state.graphId) return
  busy.value = state.graphId
  actionError.value = ''
  try {
    await request(`/api/sessions/active/${encodeURIComponent(state.graphId)}`, { method: 'DELETE' })
    await workspace.refresh()
  } catch (error) {
    actionError.value = error.message
  } finally {
    busy.value = null
  }
}
</script>

<template>
  <div class="workbench">
    <aside class="sidebar" aria-label="Projects">
      <div class="brand">
        <span class="brand-icon" aria-hidden="true">◇</span>
        <div><strong>Terrarium</strong><span>Workbench</span></div>
      </div>
      <button class="primary new-session" @click="mode = 'start'"><span aria-hidden="true">＋</span> New session</button>
      <div class="sidebar-heading">
        <h2>Projects</h2>
        <button class="icon-button" aria-label="Add project" title="Add project" @click="mode = 'project'">+</button>
      </div>
      <div class="project-list">
        <section v-for="item in projectGroups" :key="item.id ?? 'unassigned'" class="project-group">
          <div class="project-heading" :class="{ active: project?.id === item.id && (!graph || collapsed.has(item.id)) }">
            <button class="icon-button project-fold" :aria-expanded="!collapsed.has(item.id)"
              :aria-label="`${collapsed.has(item.id) ? 'Expand' : 'Collapse'} ${item.name}`"
              @click="toggleProject(item.id)">
              <UiIcon v-if="item.id" class="project-folder" :name="collapsed.has(item.id) ? 'folder' : 'folderOpen'" />
              <UiIcon class="project-chevron" name="chevron" />
            </button>
            <button class="project-row" :title="item.path" @click="item.id ? chooseProject(item.id) : toggleProject(null)">
              {{ item.name }}
            </button>
          </div>
          <button
            v-for="row in item.sessions" v-show="!collapsed.has(item.id)"
            :key="row.id" class="session-row" :class="{ active: state.graphId && row.runtime_id === state.graphId }"
            :disabled="busy === row.id" @click="openSession(row)"
          >
            <i :class="{ live: row.is_live }"></i>{{ row.config_name }}
            <small v-if="!row.is_live">Resume</small>
          </button>
        </section>
        <p v-if="!state.projects.length && !state.loading" class="sidebar-empty">Add a folder to organize your sessions.</p>
      </div>
      <footer class="sidebar-footer">
        <button ref="globalSettingsButton" type="button" class="icon-button sidebar-settings"
          aria-label="Settings" title="Settings" aria-haspopup="dialog" @click="mode = 'global-settings'">
          <UiIcon name="gear" />
        </button>
        <span>Powered by <a href="https://github.com/Kohaku-Lab/KohakuTerrarium" target="_blank" rel="noreferrer">KohakuTerrarium</a></span>
      </footer>
    </aside>

    <main class="workspace">
      <header class="workspace-header">
        <div class="workspace-heading">
          <nav class="breadcrumb" aria-label="Breadcrumb">
            <span v-if="project" :title="project.path">{{ project.name }}</span>
            <span v-if="project && (graph || state.draft)" aria-hidden="true">/</span>
            <button v-if="focusedNode" class="breadcrumb-link" title="Back to canvas" @click="focus = null">{{ graph.name }}</button>
            <strong v-else>{{ graph?.name || (state.draft ? 'New session' : project ? 'Sessions' : 'Workspace') }}</strong>
            <template v-if="focusedNode">
              <span aria-hidden="true">/</span>
              <strong>{{ focusedChannel ? '#' : '' }}{{ focusedNode.name }}</strong>
            </template>
          </nav>
          <p v-if="focusedChannel" class="focused-detail" :title="focusedDetail">{{ focusedDetail }}</p>
        </div>
        <div v-if="graph || state.draft" class="toolbar">
          <span v-if="graph" class="status-chip"><i></i> Running</span>
          <button v-if="!focus" @click="addCreature()">＋ Add Creature</button>
          <button v-if="graph && !focus" @click="mode = 'channel'">＋ Add Channel</button>
          <button v-if="session?.is_live" :disabled="busy !== null" @click="stopSession">Stop</button>
          <template v-if="focusedNode">
            <span class="toolbar-divider" aria-hidden="true"></span>
            <button
              v-if="!focusedChannel" class="icon-button" :class="{ active: focusedMode === 'trajectory' }"
              :aria-label="`Trajectory of ${focusedNode.name}`" :aria-pressed="focusedMode === 'trajectory'" title="Trajectory"
              @click="toggleTrajectory"
            ><UiIcon name="trajectory" /></button>
            <button class="icon-button" aria-label="Back to canvas" title="Back to canvas (Esc)" @click="focus = null"><UiIcon name="collapse" /></button>
            <button v-if="!focusedChannel" class="icon-button" :aria-label="`Configure ${focusedNode.name}`" title="Node settings" @click="configure(focus)"><UiIcon name="gear" /></button>
          </template>
        </div>
      </header>
      <div v-if="actionError || state.error" class="error-banner" role="alert">
        {{ actionError || state.error }}
        <button v-if="state.error" @click="workspace.refresh">Retry</button>
      </div>
      <section class="workspace-body" @dblclick.self="state.draft && addCreature()"
        @pointermove="canvasActions.track($event)" @contextmenu="state.draft && canvasActions.open($event)">
        <CanvasActions ref="canvasActions" :canvas="canvas" :graph="graph" :project-id="state.projectId"
          :enabled="Boolean(!state.loading && (graph || state.draft) && !focus && !mode && !busy)"
          @add="addCreature" @pasted="started" @removed="removed" @error="actionError = $event" />
        <div v-if="state.loading" class="empty-state" role="status">Connecting to KohakuTerrarium…</div>
        <template v-else-if="graph">
          <GraphCanvas
            v-show="!focus" ref="canvas" :key="session?.conversation_id || graph.graph_id" :graph="graph" :trajectory="trajectory"
            :layout-id="session?.conversation_id || graph.graph_id" :chat="chat" :focused="focus"
            :selected-creature="state.selectedCreature" :activity="activity" :refresh="workspace.refresh" :settings="configure"
            @select="state.selectedCreature = $event" @focus="focus = $event; state.selectedCreature = $event.startsWith('creature:') ? $event.slice(9) : null"
            @add="addCreature" @context="(event, node) => canvasActions.open(event, node)" @error="actionError = $event"
          />
          <section v-if="focusedNode" class="focused-panel" :class="{ 'focused-channel': focusedChannel }">
            <TrajectoryView
              v-if="focusedMode === 'trajectory'" :key="`${focus}:${focusedSubagent || 'main'}`" :state="focusedTrajectory" :name="focusedView.name || focusedNode.name" focused
              :load="focusedSubagent ? noop : () => trajectory.load(focus)" :older="focusedSubagent ? noop : () => trajectory.load(focus, graph, true)"
              :detail="focusedSubagent ? undefined : recordId => trajectory.loadDetail(focus, recordId, graph)"
              :reveal="focusedState.reveal" :locate="focusedSubagent ? undefined : target => chat.revealMessage(focus, target)"
              :take-reveal="nonce => chat.takeReveal(focus, 'trajectory', nonce)"
              :prompt="focusedSubagent ? undefined : trajectory.forNode(focus).prompt" :load-prompt="focusedSubagent ? undefined : () => trajectory.loadPrompt(focus, graph)"
            />
            <NodeChat
              v-else :key="`${focus}:${focusedSubagent || 'main'}`" :chat="focusedView" :parent="focusedState"
              :read-only="Boolean(focusedSubagent) && !focusedView.canReceive"
              :name="focusedSubagent ? focusedView.name : focusedNode.name" :channel="focusedChannel" :graph-id="focusedSubagent ? undefined : graph.graph_id" focused
              :connected="chat.connection.chat" :model="focusedSubagent ? undefined : focusedNode"
              :send="(message, images) => focusedSubagent ? chat.sendToSubagent(focus, focusedSubagent, message) : chat.send(focus, message, images)"
              :queue-action="focusedSubagent || focusedChannel ? undefined : (id, action, text) => chat.changeMessageQueue(focus, id, action, text)"
              :reveal="focusedSubagent ? null : focusedState.reveal" :promote="jobId => chat.promote(focus, jobId)" :stop-job="jobId => chat.stopJob(focus, jobId)"
              :take-reveal="nonce => chat.takeReveal(focus, 'chat', nonce)"
              :show-in-trajectory="recordId => chat.revealRecord(focus, recordId)"
              :older="focusedSubagent ? noop : () => chat.loadHistory(focus, graph, true)" :interrupt="focusedSubagent ? undefined : () => chat.interrupt(focus)"
              :inventory="focusedSubagent ? undefined : () => chat.loadInventory(focus)" :detail="focusedSubagent ? undefined : message => chat.loadDetail(focus, message)"
              :command-reply="focusedSubagent ? undefined : (message, confirmed) => chat.respondCommand(focus, message, confirmed)"
              :reply-prompt="focusedSubagent ? undefined : (eventId, actionId, values) => chat.replyToPrompt(focus, eventId, actionId, values)"
            />
            <SubagentSelector
              v-if="focusedRuns.length" :runs="focusedRuns" :selected="focusedSubagent" :name="focusedNode.name"
              @select="jobId => chat.selectSubagent(focus, jobId)"
            />
          </section>
        </template>
        <div v-else class="empty-state">
          <span v-if="state.draft" class="empty-icon" aria-hidden="true">◇</span>
          <UiIcon v-else class="empty-folder" name="folder" />
          <h1>{{ state.draft ? 'Add your first Creature' : project ? project.name : 'Open a project' }}</h1>
          <p v-if="state.draft">A Creature is a reusable agent. Add others and connect them when you need them to collaborate.</p>
          <p v-else-if="project">{{ project.path }}</p>
          <p v-else>Choose the folder where your Creatures will work.</p>
          <button class="primary" @click="state.draft ? addCreature() : mode = project ? 'start' : 'project'">
            {{ state.draft ? 'Add Creature' : project ? 'New session' : 'Add project' }}
          </button>
        </div>
      </section>
    </main>
    <div class="chat-toasts" aria-live="polite">
      <article v-for="toast in toasts" :key="toast.id" class="chat-toast" :data-level="toast.row.spec.level">
        <div>
          <strong>{{ toast.name }}<template v-if="toast.row.spec.title"> · {{ toast.row.spec.title }}</template></strong>
          <p v-if="toast.row.spec.text || toast.row.spec.message">{{ toast.row.spec.text || toast.row.spec.message }}</p>
        </div>
        <button type="button" class="icon-button" aria-label="Dismiss notification" @click="chat.dismissToast(toast.id)">×</button>
      </article>
    </div>
    <GlobalSettingsDialog v-if="mode === 'global-settings'" @close="closeGlobalSettings" />
    <ProjectDialog v-else-if="mode === 'project'" :save="workspace.addProject" @close="mode = null" />
    <ResumeDialog v-else-if="mode === 'resume'" :session="resumeTarget" :resume="resumeSession" @close="mode = null" />
    <ChannelDialog v-else-if="mode === 'channel'" :graph-id="state.graphId" @close="mode = null" @created="mode = null; workspace.refresh()" />
    <SettingsDialog
      :project-path="session?.project?.path || project?.path"
      v-else-if="mode === 'settings' && settingsCreature" :graph-id="state.graphId" :creature="settingsCreature"
      :chat-state="chat.forNode('creature:' + settingsTarget)" :retest="message => chat.send('creature:' + settingsTarget, message)"
      @close="mode = null" @updated="workspace.refresh" @restart="restartWithSettings"
    />
    <StartDialog
      v-else-if="['start', 'add'].includes(mode)" :projects="state.projects" :sessions="state.sessions" :project-id="state.projectId" :mode="mode"
      :graph-id="mode === 'add' ? state.graphId : null" @close="mode = null" @project="mode = 'project'"
      @draft="startDraft" @started="started"
    />
  </div>
</template>
