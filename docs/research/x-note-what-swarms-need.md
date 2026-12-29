# Raw note: what a swarm needs

Source: [post by @nichochar on X](https://x.com/nichochar/status/2136904943441473570), pasted in by the owner on 2026-12-26. One person's experience with dozens of agents, not measured evidence. The text below is unedited.

---

swarm things:

- most of the time “swarm”just means > 2
- swarming with 20 or so deepseeks will teach you a lot about swarms and swarm tooling, if you’re curious
- swarms need communication tools: broadcast to the whole swarm, 1 to 1 messaging and many to many (typically this is a message board, you can use anything like a notion db or vercel board or just tell them to build one, very easy)
- behaviors emerge. if you swarm with many agents they will start organizing (coordinators, executors, verifiers, etc…)
- if the number of agents gets too high they typically start doomscrolling: catching up w the swarm takes up all their time and tokens. The number at which this happens depends on how smart the models are (they organize better) and their context windows
- i have only swarmed with dozens of agents, the largest i’ve heard of were at labs and reach hundreds of agents. i have not heard of thousands at this point
- it’s useful for breadth
- it’s useful if your task is long and highly verifiable (like “build a new browser in blood, aim to copy 100% of chrome functionality”)
- you should build tools to introspect your swarm! it’s good to know what the roles are, and i find it interesting to see how the coordinators set verification techniques
- it’s not that hard. it’s just a bit expensive, but it’s really not expensive if you use oss models. The problem is large models like fable exhibit much more interesting swarm behavior so most of the people actually running 40 fables are labs. 

i wish there was more open research and building on swarms! if you use some please share your experience, im extremely interested
