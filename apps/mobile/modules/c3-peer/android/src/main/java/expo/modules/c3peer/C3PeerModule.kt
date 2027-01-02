package expo.modules.c3peer

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.functions.Coroutine
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.util.concurrent.ConcurrentHashMap

class C3PeerModule : Module() {
  private val peers = ConcurrentHashMap<String, Peer>()

  override fun definition() = ModuleDefinition {
    Name("C3Peer")

    AsyncFunction("offer") Coroutine { id: String, servers: List<String>, trickle: Boolean ->
      withContext(Dispatchers.IO) {
        val peer =
          Peer(requireNotNull(appContext.reactContext).applicationContext, id, servers, trickle)
        peers[id] = peer
        peer.offer()
      }
    }
    AsyncFunction("nextBatch") Coroutine { id: String ->
      withContext(Dispatchers.IO) { requireNotNull(peers[id]).gathering.next() }
    }
    Function("confirm") { id: String -> requireNotNull(peers[id]).confirm() }
    AsyncFunction("connect") Coroutine
      { id: String, answer: String, deadline: Double, token: String ->
        withContext(Dispatchers.IO) {
          requireNotNull(peers[id]).connect(answer, deadline.toLong(), token)
        }
      }
    Function("renew") { id: String, deadline: Double ->
      peers[id]?.renew(deadline.toLong()) ?: false
    }
    Function("state") { id: String -> peers[id]?.state() ?: "cancelled" }
    AsyncFunction("close") Coroutine { id: String ->
      withContext(Dispatchers.IO) { peers.remove(id)?.close() }
    }
    OnDestroy {
      peers.values.forEach { Peer.timer.execute(it::close) }
      peers.clear()
    }
  }
}
