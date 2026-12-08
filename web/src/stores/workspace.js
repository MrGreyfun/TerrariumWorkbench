import { computed, reactive } from 'vue'
import { request } from '../api/kt.js'
import { followGraph } from './canvas.js'

const lastSession = 'terrarium-workbench.last-session'

export function createWorkspace() {
  const state = reactive({
    projects: [], sessions: [], graphs: [], projectId: null,
    graphId: null, draft: false, selectedCreature: null, error: '', loading: true,
  })
  const project = computed(() => state.projects.find(item => item.id === state.projectId))
  const graph = computed(() => state.graphs.find(item => item.graph_id === state.graphId))
  const session = computed(() => state.sessions.find(item => item.runtime_id === state.graphId))
  let restore = true
  let refreshSequence = 0

  function show(row) {
    state.projectId = row.project?.id || state.projectId
    state.graphId = row.runtime_id
    state.selectedCreature = null
    state.draft = false
    if (row.runtime_id) localStorage.setItem(lastSession, row.conversation_id || row.runtime_id)
  }

  async function refresh() {
    const sequence = ++refreshSequence
    try {
      const [workspace, topology] = await Promise.all([
        request('/api/workbench/workspace'), request('/api/runtime/graph'),
      ])
      if (sequence !== refreshSequence) return
      state.projects = workspace.projects
      state.sessions = workspace.sessions
      state.graphs = topology.graphs
      if (restore) {
        restore = false
        const last = localStorage.getItem(lastSession)
        const row = state.sessions.find(item => item.is_live &&
          [item.conversation_id, item.runtime_id].includes(last))
        if (row) show(row)
      }
      if (state.graphId) {
        const next = followGraph(state.graphs, state.graphId, state.selectedCreature)
        if (next !== state.graphId) {
          const selectedRow = state.sessions.find(item => item.runtime_id === next)
          state.graphId = next
          if (selectedRow) localStorage.setItem(lastSession, selectedRow.conversation_id || next)
          if (!next) state.selectedCreature = null
        }
      }
      if (!state.projectId) state.projectId = state.projects[0]?.id || null
      state.error = ''
    } catch (error) {
      if (sequence === refreshSequence) state.error = error.message
    } finally {
      if (sequence === refreshSequence) state.loading = false
    }
  }

  function blank(projectId) {
    state.projectId = projectId
    state.graphId = null
    state.selectedCreature = null
    state.draft = true
  }

  async function openGraph(graphId) {
    await refresh()
    const row = state.sessions.find(item => item.runtime_id === graphId)
    if (row) {
      if (state.graphId !== graphId) show(row)
    } else {
      state.graphId = graphId
      state.draft = false
      localStorage.setItem(lastSession, graphId)
    }
  }

  async function addProject(path) {
    const saved = await request('/api/projects', { method: 'POST', body: { path } })
    await refresh()
    state.projectId = saved.id
    return saved
  }

  return { state, project, graph, session, refresh, show, blank, openGraph, addProject }
}
