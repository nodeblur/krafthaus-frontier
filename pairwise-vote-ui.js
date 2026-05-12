(function initKrafthausPairwiseVoteUi(global) {
  function createPairwiseVoteController(options = {}) {
    const projectList = Array.isArray(options.projectList) ? options.projectList : [];
    const voteStorageKey = options.voteStorageKey || "krafthausVotes";
    const getVoteState =
      typeof options.getVoteState === "function" ? options.getVoteState : () => ({ total: 0, counts: {}, last: null });
    const saveVoteState = typeof options.saveVoteState === "function" ? options.saveVoteState : () => {};
    const formatTimestamp =
      typeof options.formatTimestamp === "function" ? options.formatTimestamp : (value) => String(value || "");

    let previousPair = [];
    let currentPair = { left: null, right: null };

    function updateVoteUI() {
      const totalElement = document.getElementById("vote-total");
      const topElement = document.getElementById("vote-top");
      const lastElement = document.getElementById("vote-last");
      if (!totalElement || !topElement || !lastElement) {
        return;
      }

      const leadNameElement = document.getElementById("pairwise-lead-name");
      const leadShareElement = document.getElementById("pairwise-lead-share");
      const leadGapElement = document.getElementById("pairwise-gap");
      const leadVolumeElement = document.getElementById("pairwise-volume");
      const leadBarElement = document.getElementById("pairwise-lead-bar");

      const state = getVoteState();
      totalElement.textContent = state.total.toString();
      if (leadVolumeElement) {
        leadVolumeElement.textContent = state.total.toString();
      }

      const entries = Object.entries(state.counts);
      if (!entries.length) {
        topElement.textContent = "-";
        if (leadNameElement) leadNameElement.textContent = "-";
        if (leadShareElement) leadShareElement.textContent = "-";
        if (leadGapElement) leadGapElement.textContent = "-";
        if (leadBarElement) leadBarElement.style.width = "0%";
      } else {
        entries.sort((a, b) => b[1] - a[1]);
        const topThree = entries.slice(0, 3).map(([name, count]) => `${name} (${count})`);
        topElement.textContent = topThree.join(", ");

        const [leaderName, leaderCount] = entries[0];
        const runnerUpCount = entries[1] ? entries[1][1] : 0;
        const leadShare = state.total ? Math.round((leaderCount / state.total) * 100) : 0;
        const leadGap = leaderCount - runnerUpCount;

        if (leadNameElement) leadNameElement.textContent = leaderName;
        if (leadShareElement) leadShareElement.textContent = `${leadShare}%`;
        if (leadGapElement) leadGapElement.textContent = `+${leadGap} vote${leadGap === 1 ? "" : "s"}`;
        if (leadBarElement) leadBarElement.style.width = `${Math.max(8, leadShare)}%`;
      }

      if (state.last) {
        lastElement.textContent = `${state.last.name} - ${formatTimestamp(state.last.ts)}`;
      } else {
        lastElement.textContent = "-";
      }
    }

    function showRandomProjects() {
      const firstNameElement = document.getElementById("project1_name");
      const secondNameElement = document.getElementById("project2_name");
      const firstVisualElement = document.getElementById("project1_visual");
      const secondVisualElement = document.getElementById("project2_visual");
      const firstTagElement = document.getElementById("project1_tag");
      const secondTagElement = document.getElementById("project2_tag");
      const firstTitleElement = document.getElementById("project1_title");
      const secondTitleElement = document.getElementById("project2_title");

      if (
        !firstNameElement ||
        !secondNameElement ||
        !firstVisualElement ||
        !secondVisualElement ||
        !firstTagElement ||
        !secondTagElement ||
        !firstTitleElement ||
        !secondTitleElement ||
        !projectList.length
      ) {
        return;
      }

      let firstIndex;
      let secondIndex;

      do {
        firstIndex = Math.floor(Math.random() * projectList.length);
        secondIndex = Math.floor(Math.random() * projectList.length);
      } while (firstIndex === secondIndex || [firstIndex, secondIndex].toString() === previousPair.toString());

      currentPair = {
        left: projectList[firstIndex],
        right: projectList[secondIndex],
      };

      firstNameElement.textContent = currentPair.left.name;
      secondNameElement.textContent = currentPair.right.name;
      firstVisualElement.style.background = currentPair.left.visualGradient;
      secondVisualElement.style.background = currentPair.right.visualGradient;
      firstTagElement.textContent = currentPair.left.visualTag;
      secondTagElement.textContent = currentPair.right.visualTag;
      firstTitleElement.textContent = currentPair.left.visualTitle;
      secondTitleElement.textContent = currentPair.right.visualTitle;

      previousPair = [firstIndex, secondIndex];
    }

    function vote(side) {
      const statusElement = document.getElementById("vote-status");
      const selected = currentPair[side];
      if (!selected) return;

      const state = getVoteState();
      state.counts[selected.name] = (state.counts[selected.name] || 0) + 1;
      state.total += 1;
      state.last = { name: selected.name, ts: Date.now() };
      saveVoteState(state);
      updateVoteUI();

      if (statusElement) {
        statusElement.textContent = `Preference recorded for ${selected.name}. Loading next comparison...`;
      }

      setTimeout(() => {
        showRandomProjects();
        if (statusElement) {
          statusElement.textContent = "Next comparison ready.";
        }
      }, 900);
    }

    function resetVotes() {
      if (!window.confirm("Reset your local pairwise comparisons?")) {
        return;
      }
      localStorage.removeItem(voteStorageKey);
      updateVoteUI();
      const statusElement = document.getElementById("vote-status");
      if (statusElement) {
        statusElement.textContent = "Local comparisons reset.";
      }
    }

    return {
      updateVoteUI,
      showRandomProjects,
      vote,
      resetVotes,
    };
  }

  global.KrafthausPairwiseVoteUi = {
    createPairwiseVoteController,
  };
})(window);
