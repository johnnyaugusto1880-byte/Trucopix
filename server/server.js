import { WebSocketServer } from "ws";

const RANKS = ["4", "5", "6", "7", "Q", "J", "K", "A", "2", "3"];
const SUITS = [
  { sym: "♦", power: 1, red: true },
  { sym: "♠", power: 2, red: false },
  { sym: "♥", power: 3, red: true },
  { sym: "♣", power: 4, red: false }
];
const LADDER = [1, 3, 6, 9, 12];

const port = process.env.PORT || 8080;
const wss = new WebSocketServer({ port });
const rooms = new Map();

function createDeck() {
  const deck = [];
  for (const suit of SUITS) {
    for (let rankIdx = 0; rankIdx < RANKS.length; rankIdx++) {
      deck.push({ rank: RANKS[rankIdx], rankIdx, suit });
    }
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

function getOrCreateRoom(code, mode = "solo") {
  if (!rooms.has(code)) {
    rooms.set(code, {
      code,
      mode,
      maxSeats: mode === "duplas" ? 4 : 2,
      seats: [],
      vira: null,
      hands: {},
      table: [],
      stakeIdx: 0,
      turnIdx: 0,
      scoreA: 0,
      scoreB: 0
    });
  }
  return rooms.get(code);
}

function dealRoom(room) {
  const deck = createDeck();
  room.vira = deck.pop();
  room.table = [];
  room.stakeIdx = 0;
  room.hands = {};
  room.turnIdx = 0;
  room.seats.forEach((seat, idx) => {
    room.hands[seat.clientId] = deck.splice(0, 3);
    seat.team = idx % 2 === 0 ? "A" : "B";
  });
}

function broadcast(room, payload) {
  const data = JSON.stringify(payload);
  for (const seat of room.seats) {
    if (seat.ws.readyState === 1) seat.ws.send(data);
  }
}

function sendState(room) {
  const publicSeats = room.seats.map((s) => ({
    clientId: s.clientId,
    nick: s.nick,
    team: s.team
  }));

  for (const seat of room.seats) {
    if (seat.ws.readyState !== 1) continue;
    seat.ws.send(JSON.stringify({
      type: "state",
      room: room.code,
      mode: room.mode,
      seats: publicSeats,
      vira: room.vira,
      hand: room.hands[seat.clientId] || [],
      table: room.table,
      stakePts: LADDER[room.stakeIdx],
      stakeIdx: room.stakeIdx,
      turnClientId: room.seats[room.turnIdx]?.clientId || null,
      scoreA: room.scoreA,
      scoreB: room.scoreB
    }));
  }
}

wss.on("connection", (ws) => {
  let currentRoom = null;
  let currentClientId = null;

  ws.on("message", (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    if (msg.type === "join") {
      const code = String(msg.room || "SALA01").toUpperCase().trim();
      const mode = msg.mode === "duplas" ? "duplas" : "solo";
      currentClientId = String(msg.clientId || "");
      currentRoom = getOrCreateRoom(code, mode);

      const existing = currentRoom.seats.find((s) => s.clientId === currentClientId);
      if (existing) {
        existing.ws = ws;
        existing.nick = msg.nick || existing.nick;
      } else if (currentRoom.seats.length < currentRoom.maxSeats) {
        currentRoom.seats.push({
          clientId: currentClientId,
          nick: msg.nick || "Jogador",
          team: "A",
          ws
        });
      }

      if (!currentRoom.vira && currentRoom.seats.length >= 2) {
        dealRoom(currentRoom);
      }
      sendState(currentRoom);
      return;
    }

    if (!currentRoom || !currentClientId) return;

    if (msg.type === "deal") {
      dealRoom(currentRoom);
      sendState(currentRoom);
    } else if (msg.type === "play") {
      const turnSeat = currentRoom.seats[currentRoom.turnIdx];
      if (!turnSeat || turnSeat.clientId !== currentClientId) return;

      const hand = currentRoom.hands[currentClientId] || [];
      const card = hand[msg.cardIndex];
      if (!card) return;

      hand.splice(msg.cardIndex, 1);
      currentRoom.table.push({ clientId: currentClientId, nick: turnSeat.nick, card });
      currentRoom.turnIdx = (currentRoom.turnIdx + 1) % currentRoom.seats.length;
      sendState(currentRoom);
    } else if (msg.type === "call_raise") {
      if (currentRoom.stakeIdx < LADDER.length - 1) {
        const caller = currentRoom.seats.find((s) => s.clientId === currentClientId);
        broadcast(currentRoom, {
          type: "raise_call",
          fromId: currentClientId,
          from: caller?.nick || "Jogador",
          targetIdx: currentRoom.stakeIdx + 1,
          stakePts: LADDER[currentRoom.stakeIdx + 1]
        });
      }
    } else if (msg.type === "accept_raise") {
      if (msg.targetIdx > currentRoom.stakeIdx && msg.targetIdx < LADDER.length) {
        currentRoom.stakeIdx = msg.targetIdx;
        sendState(currentRoom);
      }
    } else if (msg.type === "fold") {
      const folder = currentRoom.seats.find((s) => s.clientId === currentClientId);
      const pts = LADDER[currentRoom.stakeIdx];
      if (folder?.team === "A") currentRoom.scoreB += pts;
      else currentRoom.scoreA += pts;
      dealRoom(currentRoom);
      sendState(currentRoom);
    } else if (msg.type === "chat") {
      const sender = currentRoom.seats.find((s) => s.clientId === currentClientId);
      broadcast(currentRoom, {
        type: "chat",
        from: sender?.nick || "Jogador",
        text: String(msg.text || "").slice(0, 120)
      });
    }
  });
});

console.log(`Naipe server rodando na porta ${port}`);
