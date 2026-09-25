
import getpass
import json
import logging
import os
import threading
import time
from functools import partial
from multiprocessing.pool import ThreadPool
from pathlib import Path
from typing import Literal, Optional, Union
from urllib.parse import urljoin

import pandas as pd
import requests
import tqdm
from helpful_functions import (
    expand_dict_columns,
    save_pnl,
    save_simulation_result,
    save_yearly_stats,
)

DEV = False

_UNSET = object()

Category = Optional[
    Literal[
        "PRICE_REVERSION",
        "PRICE_MOMENTUM",
        "VOLUME",
        "FUNDAMENTAL",
        "ANALYST",
        "PRICE_VOLUME",
        "RELATION",
        "SENTIMENT",
    ]
]


class SingleSession(requests.Session):
    _instance = None
    _lock = threading.Lock()
    _relogin_lock = threading.Lock()
    _initialized = False

    def __new__(cls, *args, **kwargs):
        if cls._instance is None:
            with cls._lock:
                if cls._instance is None:
                    cls._instance = super().__new__(cls)
        return cls._instance

    def __init__(self, *args, **kwargs):
        if not self._initialized:
            super(SingleSession, self).__init__(*args, **kwargs)
            self._install_retries()
            self._initialized = True

    def _install_retries(self):
        """Auto-retry with EXPONENTIAL BACKOFF when the connection to WorldQuant drops or BRAIN
        returns a transient error (429/5xx), honouring any Retry-After header. So a network blip
        recovers on its own instead of failing the whole call — like resilient notebook usage.
        Backoff: 0, 1.5, 3, 6, 12s. connect-retries are always safe (the request never left);
        read is kept low so a POST whose reply was lost isn't blindly repeated."""
        try:
            from requests.adapters import HTTPAdapter
            try:
                from urllib3.util.retry import Retry
            except Exception:  # pragma: no cover
                from requests.packages.urllib3.util.retry import Retry
            kw = dict(total=6, connect=5, read=2, status=3, backoff_factor=1.5,
                      status_forcelist=(429, 500, 502, 503, 504),
                      respect_retry_after_header=True, raise_on_status=False)
            try:
                retry = Retry(allowed_methods=frozenset(["GET", "POST", "PUT", "PATCH", "DELETE"]), **kw)
            except TypeError:  # older urllib3
                retry = Retry(method_whitelist=frozenset(["GET", "POST", "PUT", "PATCH", "DELETE"]), **kw)
            adapter = HTTPAdapter(max_retries=retry)
            self.mount("https://", adapter)
            self.mount("http://", adapter)
        except Exception:  # never let retry setup break session creation
            pass

    def get_relogin_lock(self):
        return self._relogin_lock


def setup_logger() -> logging.Logger:
    """
    This function sets up a logger that writes log messages to the console and,
    if the global variable DEV is set to True, also to a file named 'ace.log'.

    Returns:
        logger (logging.Logger): The configured logger object.

    The logger's name is set to 'ace.log'. The level of the logger and the console handler
    is set to INFO if DEV is True, and WARNING otherwise. The format for the log messages
    is: 'asctime' - 'name' - 'levelname' - 'message'.
    """
    logger = logging.getLogger("ace")
    level = logging.DEBUG if DEV else logging.INFO

    logger.setLevel(level)

    console_handler = logging.StreamHandler()
    console_handler.setLevel(level)

    formatter = logging.Formatter("%(asctime)s - %(name)s - %(levelname)s - %(message)s")
    console_handler.setFormatter(formatter)

    logger.addHandler(console_handler)

    file_handler = logging.FileHandler("ace.log")
    file_handler.setLevel(logging.DEBUG)
    file_handler.setFormatter(formatter)
    logger.addHandler(file_handler)

    return logger


logger = setup_logger()


DEFAULT_CONFIG = {
    "get_pnl": False,
    "get_stats": False,
    "save_pnl_file": False,
    "save_stats_file": False,
    "save_result_file": False,
    "check_submission": False,
    "check_self_corr": False,
    "check_prod_corr": False,
}

brain_api_url = os.environ.get("BRAIN_API_URL", "https://api.worldquantbrain.com")


def get_credentials() -> tuple[str, str]:
    """
    Retrieve or prompt for platform credentials.

    This function attempts to read credentials from a JSON file in the user's home directory.
    If the file doesn't exist or is empty, it prompts the user to enter credentials and saves them.

    Returns:
        tuple: A tuple containing the email and password.

    Raises:
        json.JSONDecodeError: If the credentials file exists but contains invalid JSON.
    """

    credential_email = os.environ.get("BRAIN_CREDENTIAL_EMAIL")
    credential_password = os.environ.get("BRAIN_CREDENTIAL_PASSWORD")

    credentials_folder_path = os.path.join(os.path.expanduser("~"), "secrets")
    credentials_file_path = os.path.join(credentials_folder_path, "platform-brain.json")

    if Path(credentials_file_path).exists() and os.path.getsize(credentials_file_path) > 2:
        with open(credentials_file_path) as file:
            data = json.loads(file.read())
    else:
        os.makedirs(credentials_folder_path, exist_ok=True)
        if credential_email and credential_password:
            email = credential_email
            password = credential_password
        else:
            email = input("Email:\n")
            password = getpass.getpass(prompt="Password:")
        data = {"email": email, "password": password}
        with open(credentials_file_path, "w") as file:
            json.dump(data, file)
    return (data["email"], data["password"])


def start_session() -> SingleSession:
    """
    Start a new session with the WorldQuant BRAIN platform.

    This function authenticates the user, handles biometric authentication if required,
    and creates a new session.

    Returns:
        SingleSession: An authenticated session object.

    Raises:
        requests.exceptions.RequestException: If there's an error during the authentication process.
    """

    s = SingleSession()
    s.auth = get_credentials()
    r = s.post(brain_api_url + "/authentication")
    logger.debug(f"New session created (ID: {id(s)}) with authentication response: {r.status_code}, {r.json()}")
    if r.status_code == requests.status_codes.codes.unauthorized:
        if r.headers["WWW-Authenticate"] == "persona":
            print(
                "Complete biometrics authentication and press any key to continue: \n"
                + urljoin(r.url, r.headers["Location"])
                + "\n"
            )
            input()
            s.post(urljoin(r.url, r.headers["Location"]))

            while True:
                if s.post(urljoin(r.url, r.headers["Location"])).status_code != 201:
                    input(
                        "Biometrics authentication is not complete. Please try again and press any key when completed \n"
                    )
                else:
                    break
        else:
            logger.error("\nIncorrect email or password\n")
            with open(
                os.path.join(os.path.expanduser("~"), "secrets/platform-brain.json"),
                "w",
            ) as file:
                json.dump({}, file)
            return start_session()
    return s


def check_session_timeout(s: SingleSession) -> int:
    """
    Check if the current session has timed out.

    Args:
        s (SingleSession): The current session object.

    Returns:
        int: The number of seconds until the session expires, or 0 if the session has expired or an error occurred.
    """

    authentication_url = brain_api_url + "/authentication"
    try:
        result = s.get(authentication_url).json()["token"]["expiry"]
        logger.debug(f"Session (ID: {id(s)}) timeout check result: {result}")
        return result
    except Exception:
        return 0


def generate_alpha(
    regular: Optional[str] = None,
    selection: Optional[str] = None,
    combo: Optional[str] = None,
    alpha_type: Literal["REGULAR", "REGION_AGNOSTIC", "SUPER", "PYTHON"] = "REGULAR",
    region: str = "USA",
    universe: str = "TOP3000",
    delay: Literal[0, 1] = 1,
    decay: int = 0,
    neutralization: str = "INDUSTRY",
    truncation: float = 0.08,
    pasteurization: Literal["ON", "OFF"] = "ON",
    test_period: str = "P0Y0M0D",
    unit_handling: Literal["VERIFY", "OFF"] = "VERIFY",
    nan_handling: Literal["ON", "OFF"] = "OFF",
    max_trade: Literal["ON", "OFF"] = "OFF",
    selection_handling: str = "POSITIVE",
    selection_limit: int = 100,
    visualization: bool = False,
    lookback: Optional[int] = None,
) -> dict:
    settings = {
        "instrumentType": "EQUITY",
        "region": region,
        "universe": universe,
        "delay": delay,
        "decay": decay,
        "neutralization": neutralization,
        "truncation": truncation,
        "pasteurization": pasteurization,
        "testPeriod": test_period,
        "maxTrade": max_trade,
        "visualization": visualization,
    }
    
    # =========================================================================
    # MODIFIED BLOCK: Added explicitly mapped unit and nan parameters for Python
    # =========================================================================
    if alpha_type == "PYTHON":
        settings["language"] = "PYTHON"
        # PYTHON alphas reject unitHandling=VERIFY and nanHandling=OFF (platform 400).
        # Only the known-bad values are coerced; anything else passes through:
        #   - unitHandling is omitted when VERIFY (units are handled in user code)
        #   - nanHandling falls back to ON when OFF is requested
        if unit_handling != "VERIFY":
            settings["unitHandling"] = unit_handling
        settings["nanHandling"] = nan_handling if nan_handling != "OFF" else "ON"
        if lookback is not None:
            settings["lookback"] = lookback
            
        simulation_data = {
            "type": "REGULAR", 
            "settings": settings,
            "regular": regular,
        }
    elif alpha_type in {"REGULAR", "REGION_AGNOSTIC"}:
        settings["language"] = "FASTEXPR"
        settings["unitHandling"] = unit_handling
        settings["nanHandling"] = nan_handling
        simulation_data = {
            "type": alpha_type,
            "settings": settings,
            "regular": regular,
        }
    elif alpha_type == "SUPER":
        settings["language"] = "FASTEXPR"
        settings["unitHandling"] = unit_handling
        settings["nanHandling"] = nan_handling
        simulation_data = {
            "type": alpha_type,
            "settings": {
                **settings,
                "selectionHandling": selection_handling,
                "selectionLimit": selection_limit,
            },
            "combo": combo,
            "selection": selection,
        }
    else:
        logger.error("alpha_type should be REGULAR, REGION_AGNOSTIC, SUPER, or PYTHON")
        return {}
    return simulation_data


def check_session_and_relogin(s: SingleSession) -> SingleSession:
    """
    Studio build: NEVER auto-relogin.

    The original version called start_session() (interactive biometrics) whenever
    the auth check reported fewer than 2000 seconds — but that check returns 0 on
    any transient network hiccup, which produced spurious "session expired mid-run"
    failures near the end of a run. The Studio app manages the session itself via
    session_manager; here we just return the current session unchanged.
    """
    return s


def _ace_progress(progress, **payload):
    if not progress:
        return
    try:
        progress(**payload)
    except Exception:
        pass


def _ace_cancelled(should_cancel) -> bool:
    try:
        return bool(should_cancel and should_cancel())
    except Exception:
        return False


def _ace_interruptible_sleep(seconds: float, should_cancel=None) -> bool:
    """Sleep while remaining cancellable. Returns False when cancelled."""
    end = time.monotonic() + max(0.0, float(seconds or 0))
    while time.monotonic() < end:
        if _ace_cancelled(should_cancel):
            return False
        time.sleep(min(.25, max(0.0, end - time.monotonic())))
    return not _ace_cancelled(should_cancel)


def _ace_json(response) -> dict:
    try:
        payload = response.json()
        return payload if isinstance(payload, dict) else {}
    except Exception:
        return {}


def start_simulation(s: SingleSession, simulate_data: Union[list[dict], dict], *, request_timeout: float = 90) -> requests.Response:
    """Submit work to BRAIN with a bounded network request timeout.

    The simulation itself may run much longer; this timeout only bounds the HTTP submit request.
    """
    return s.post(brain_api_url + "/simulations", json=simulate_data, timeout=(15, max(30, float(request_timeout))))


def simulation_progress(
    s: SingleSession,
    simulate_response: requests.Response,
    *,
    max_wait_seconds: int = 1800,
    should_cancel=None,
    progress=None,
) -> dict:
    """Monitor one simulation with cancellation, phase reporting and a wall-clock deadline."""
    if simulate_response.status_code // 100 != 2:
        text = (simulate_response.text or "")[:300]
        return {"completed": False, "result": {}, "error": f"BRAIN submit HTTP {simulate_response.status_code}: {text}"}
    simulation_progress_url = simulate_response.headers.get("Location")
    if not simulation_progress_url:
        return {"completed": False, "result": {}, "error": "BRAIN simulation response did not include a progress URL"}
    started=time.monotonic(); failures=0; last={}
    while True:
        if _ace_cancelled(should_cancel):
            return {"completed": False, "result": {}, "error": "cancelled"}
        elapsed=time.monotonic()-started
        if elapsed > max(60, int(max_wait_seconds)):
            return {"completed": False, "result": {}, "error": f"BRAIN simulation timed out after {int(elapsed)}s"}
        try:
            response=s.get(simulation_progress_url, timeout=(15, 60))
        except requests.RequestException as exc:
            failures += 1
            _ace_progress(progress, phase="brain_poll", message=f"BRAIN progress connection retry {failures}/3")
            if failures >= 3:
                return {"completed": False, "result": {}, "error": f"BRAIN progress request failed: {type(exc).__name__}"}
            if not _ace_interruptible_sleep(min(5*failures,15), should_cancel):
                return {"completed": False, "result": {}, "error": "cancelled"}
            continue
        if response.status_code // 100 != 2:
            failures += 1
            if failures >= 3:
                return {"completed": False, "result": {}, "error": f"BRAIN progress HTTP {response.status_code}"}
            if not _ace_interruptible_sleep(min(5*failures,15), should_cancel):
                return {"completed": False, "result": {}, "error": "cancelled"}
            continue
        failures=0; last=_ace_json(response); status=str(last.get("status") or "WORKING")
        try: retry_after=max(0.0,float(response.headers.get("Retry-After",0) or 0))
        except Exception: retry_after=0.0
        _ace_progress(progress, phase="brain_poll", message=f"BRAIN simulation {status.lower()} · {int(elapsed)}s elapsed")
        if retry_after <= 0:
            if status.upper()=="ERROR":
                return {"completed": False, "result": {}, "error": str(last.get("message") or "BRAIN simulation failed")[:300]}
            break
        if not _ace_interruptible_sleep(retry_after, should_cancel):
            return {"completed": False, "result": {}, "error": "cancelled"}
    alpha=last.get("alpha")
    if not alpha:
        return {"completed": False, "result": {}, "error": str(last.get("message") or "BRAIN simulation returned no alpha")[:300]}
    result=get_simulation_result_json(s, alpha, max_wait_seconds=180, should_cancel=should_cancel)
    if not result:
        return {"completed": False, "result": {}, "error": "BRAIN alpha result was unavailable after simulation"}
    return {"completed": True, "result": result}


def get_simulation_result_json(s: SingleSession, alpha_id: str, *, max_wait_seconds: int = 180, should_cancel=None) -> dict:
    """Retrieve a simulated alpha with bounded Retry-After polling."""
    if alpha_id is None:
        return {}
    started=time.monotonic()
    while time.monotonic()-started <= max(30,int(max_wait_seconds)):
        if _ace_cancelled(should_cancel):
            return {}
        try:
            result=s.get(brain_api_url + "/alphas/" + str(alpha_id), timeout=(15,60))
        except requests.RequestException:
            if not _ace_interruptible_sleep(2, should_cancel): return {}
            continue
        try: retry_after=float(result.headers.get("Retry-After",result.headers.get("retry-after",0)) or 0)
        except Exception: retry_after=0
        if retry_after>0:
            if not _ace_interruptible_sleep(retry_after, should_cancel): return {}
            continue
        if result.status_code//100 != 2:
            return {}
        return _ace_json(result)
    return {}


def _poll_child_simulation(s: SingleSession, child_id, *, max_wait_seconds: int = 300, should_cancel=None, progress=None, child_index: int = 0):
    """Wait for one BRAIN child simulation to expose its alpha or reach a terminal failure."""
    started=time.monotonic();failures=0;last_status="WORKING"
    terminal_error={"ERROR","FAILED","FAILURE","CANCELLED","CANCELED","REJECTED"}
    terminal_success={"COMPLETE","COMPLETED","DONE","SUCCESS","FINISHED"}
    while time.monotonic()-started <= max(30,int(max_wait_seconds)):
        if _ace_cancelled(should_cancel):
            return {}, {"index":child_index,"kind":"cancelled","message":"cancelled","simulation_id":child_id}
        try:
            response=s.get(brain_api_url + "/simulations/" + str(child_id), timeout=(15,60))
        except requests.RequestException as exc:
            failures+=1
            if failures>=3:
                return {}, {"index":child_index,"kind":"child_network","message":f"child status request failed: {type(exc).__name__}","simulation_id":child_id}
            if not _ace_interruptible_sleep(min(2*failures,6),should_cancel):
                return {}, {"index":child_index,"kind":"cancelled","message":"cancelled","simulation_id":child_id}
            continue
        if response.status_code//100 != 2:
            failures+=1
            if failures>=3 or response.status_code not in {408,409,425,429,500,502,503,504}:
                return {}, {"index":child_index,"kind":"child_http","message":f"child status HTTP {response.status_code}","simulation_id":child_id}
            if not _ace_interruptible_sleep(min(2*failures,6),should_cancel):
                return {}, {"index":child_index,"kind":"cancelled","message":"cancelled","simulation_id":child_id}
            continue
        failures=0;cj=_ace_json(response);alpha=cj.get("alpha")
        status=str(cj.get("status") or last_status or "WORKING").upper();last_status=status
        elapsed=int(time.monotonic()-started)
        _ace_progress(progress,phase="brain_child_poll",message=f"BRAIN child {child_index+1} {status.lower()} · {elapsed}s",
                      child_index=child_index,child_status=status,child_elapsed_seconds=elapsed)
        if alpha:return cj,None
        if status in terminal_error:
            return cj,{"index":child_index,"kind":"child_rejected","status":status,
                       "message":str(cj.get("message") or status)[:300],"simulation_id":cj.get("id") or child_id}
        if status in terminal_success:
            return cj,{"index":child_index,"kind":"child_missing_alpha","status":status,
                       "message":"BRAIN child completed without an alpha id","simulation_id":cj.get("id") or child_id}
        try:retry_after=max(0.0,float(response.headers.get("Retry-After",response.headers.get("retry-after",0)) or 0))
        except Exception:retry_after=0.0
        if not _ace_interruptible_sleep(retry_after if retry_after>0 else 1.5,should_cancel):
            return cj,{"index":child_index,"kind":"cancelled","message":"cancelled","simulation_id":child_id}
    return {}, {"index":child_index,"kind":"child_timeout","status":last_status,
                "message":f"BRAIN child simulation timed out after {int(max_wait_seconds)}s","simulation_id":child_id}


def multisimulation_progress(
    s: SingleSession,
    simulate_response: requests.Response,
    *,
    max_wait_seconds: int = 1800,
    should_cancel=None,
    progress=None,
) -> dict:
    """Monitor a multi-simulation without allowing an infinite WORKING state."""
    if simulate_response.status_code // 100 != 2:
        text=(simulate_response.text or "")[:300]
        return {"completed": False, "result": {}, "errors": [{"message":f"BRAIN submit HTTP {simulate_response.status_code}: {text}"}]}
    url=simulate_response.headers.get("Location")
    if not url:
        return {"completed": False, "result": {}, "errors": [{"message":"BRAIN multi-simulation response did not include a progress URL"}]}
    started=time.monotonic();failures=0;payload={}
    while True:
        if _ace_cancelled(should_cancel):
            return {"completed":False,"result":{},"errors":[{"message":"cancelled"}]}
        elapsed=time.monotonic()-started
        if elapsed > max(60,int(max_wait_seconds)):
            return {"completed":False,"result":{},"errors":[{"message":f"BRAIN multi-simulation timed out after {int(elapsed)}s"}]}
        try:
            response=s.get(url, timeout=(15,60))
        except requests.RequestException as exc:
            failures+=1
            _ace_progress(progress,phase="brain_poll",message=f"BRAIN batch connection retry {failures}/3")
            if failures>=3:return {"completed":False,"result":{},"errors":[{"message":f"BRAIN progress request failed: {type(exc).__name__}"}]}
            if not _ace_interruptible_sleep(min(5*failures,15),should_cancel):return {"completed":False,"result":{},"errors":[{"message":"cancelled"}]}
            continue
        if response.status_code//100 != 2:
            failures+=1
            if failures>=3:return {"completed":False,"result":{},"errors":[{"message":f"BRAIN progress HTTP {response.status_code}"}]}
            if not _ace_interruptible_sleep(min(5*failures,15),should_cancel):return {"completed":False,"result":{},"errors":[{"message":"cancelled"}]}
            continue
        failures=0;payload=_ace_json(response);raw_status=payload.get("status");status=str(raw_status or "WORKING").upper()
        try: retry_after=max(0.0,float(response.headers.get("Retry-After",response.headers.get("retry-after",0)) or 0))
        except Exception: retry_after=0.0
        children=payload.get("children") or []
        child_count=len(children) if isinstance(children,list) else 0
        # Retry-After is pacing metadata, not a state machine. BRAIN can legitimately return
        # WORKING/RUNNING without the header, so absence of Retry-After must never be interpreted
        # as completion.
        detail=f"BRAIN status {status.lower()} · elapsed {int(elapsed)}s"
        if child_count:
            detail += f" · {child_count} child result(s) exposed"
        _ace_progress(progress,phase="brain_poll",message=detail,brain_status=status,
                      elapsed_seconds=int(elapsed),child_count=child_count,retry_after=retry_after)
        terminal_error={"ERROR","FAILED","FAILURE","CANCELLED","CANCELED","REJECTED"}
        terminal_success={"COMPLETE","COMPLETED","DONE","SUCCESS","FINISHED"}
        active={"WORKING","RUNNING","PENDING","QUEUED","IN_PROGRESS","IN-PROGRESS","PROCESSING"}
        if status in terminal_error:
            return {"completed":False,"result":{},"errors":[{"kind":"brain_batch_rejected","status":status,
                "message":str(payload.get("message") or f"BRAIN multi-simulation {status.lower()}")[:300]}]}
        if status in terminal_success or (raw_status is None and child_count and retry_after<=0):
            break
        # Unknown non-terminal statuses are treated conservatively as active until the bounded
        # wall-clock deadline. This avoids turning a slow but healthy batch into mass failures.
        delay=retry_after if retry_after>0 else (1.5 if status in active else 2.0)
        if not _ace_interruptible_sleep(delay,should_cancel):
            return {"completed":False,"result":{},"errors":[{"kind":"cancelled","message":"cancelled"}]}
    children=payload.get("children") or []
    if not isinstance(children,list) or not children:
        return {"completed":False,"result":{},"errors":[{"message":str(payload.get("message") or "BRAIN returned no child simulations")[:300]}]}
    children_list=[]; child_errors=[]
    for child_index,child in enumerate(children):
        cj,child_error=_poll_child_simulation(s,child,max_wait_seconds=min(600,max(120,int(max_wait_seconds)//2)),
                                              should_cancel=should_cancel,progress=progress,child_index=child_index)
        if child_error:
            child_errors.append(child_error);continue
        alpha=cj.get("alpha")
        result=get_simulation_result_json(s,alpha,max_wait_seconds=240,should_cancel=should_cancel)
        if result: children_list.append(result)
        else: child_errors.append({"index":child_index,"kind":"alpha_result_timeout",
                                   "message":"alpha result unavailable after child completion","simulation_id":child})
    if not children_list:
        return {"completed":False,"result":{},"errors":child_errors}
    return {"completed":True,"result":children_list,"errors":child_errors}

def get_prod_corr(s: SingleSession, alpha_id: str) -> pd.DataFrame:
    """
    Retrieve the production correlation data for a specific alpha.

    Args:
        s (SingleSession): An authenticated session object.
        alpha_id (str): The ID of the alpha.

    Returns:
        pandas.DataFrame: A DataFrame containing the production correlation data.

    Raises:
        requests.exceptions.RequestException: If there's an error in the API request.
    """

    while True:
        result = s.get(brain_api_url + "/alphas/" + alpha_id + "/correlations/prod")
        if "retry-after" in result.headers:
            time.sleep(float(result.headers["Retry-After"]))
        else:
            break
    if result.json().get("records", 0) == 0:
        logger.warning(f"Failed to get production correlation for alpha_id {alpha_id}. {result.json()}")
        return pd.DataFrame()
    columns = [dct["name"] for dct in result.json()["schema"]["properties"]]
    prod_corr_df = pd.DataFrame(result.json()["records"], columns=columns).assign(alpha_id=alpha_id)
    prod_corr_df["alpha_max_prod_corr"] = result.json()["max"]
    prod_corr_df["alpha_min_prod_corr"] = result.json()["min"]

    return prod_corr_df


def check_prod_corr_test(s: SingleSession, alpha_id: str, threshold: float = 0.7) -> pd.DataFrame:
    """
    Check if the alpha's production correlation passes a specified threshold.

    Args:
        s (SingleSession): An authenticated session object.
        alpha_id (str): The ID of the alpha.
        threshold (float, optional): The correlation threshold. Defaults to 0.7.

    Returns:
        pandas.DataFrame: A DataFrame containing the test result.

    Raises:
        requests.exceptions.RequestException: If there's an error in the API request.
    """

    prod_corr_df = get_prod_corr(s, alpha_id)
    if prod_corr_df.empty:
        result = [
            {
                "test": "PROD_CORRELATION",
                "result": "NONE",
                "limit": threshold,
                "value": None,
                "alpha_id": alpha_id,
            }
        ]
    else:
        value = prod_corr_df[prod_corr_df.alphas > 0]["max"].max()
        result = [
            {
                "test": "PROD_CORRELATION",
                "result": "PASS" if value <= threshold else "FAIL",
                "limit": threshold,
                "value": value,
                "alpha_id": alpha_id,
            }
        ]
    return pd.DataFrame(result)


def get_self_corr(s: SingleSession, alpha_id: str) -> pd.DataFrame:
    """
    Retrieve the self-correlation data for a specific alpha.

    Args:
        s (SingleSession): An authenticated session object.
        alpha_id (str): The ID of the alpha.

    Returns:
        pandas.DataFrame: A DataFrame containing the self-correlation data.

    Raises:
        requests.exceptions.RequestException: If there's an error in the API request.
    """

    while True:
        result = s.get(brain_api_url + "/alphas/" + alpha_id + "/correlations/self")
        if "retry-after" in result.headers:
            time.sleep(float(result.headers["Retry-After"]))
        else:
            break
    if result.json().get("records", 0) == 0:
        logger.warning(f"Failed to get self correlation for alpha_id {alpha_id}. {result.json()}")
        return pd.DataFrame()

    records_len = len(result.json()["records"])
    if records_len == 0:
        logger.warning(f"No self correlation for alpha_id {alpha_id}")
        return pd.DataFrame()

    columns = [dct["name"] for dct in result.json()["schema"]["properties"]]
    self_corr_df = pd.DataFrame(result.json()["records"], columns=columns).assign(alpha_id=alpha_id)
    self_corr_df["alpha_max_self_corr"] = result.json()["max"]
    self_corr_df["alpha_min_self_corr"] = result.json()["min"]

    return self_corr_df


def check_self_corr_test(s: SingleSession, alpha_id: str, threshold: float = 0.7) -> pd.DataFrame:
    """
    Check if the alpha's self-correlation passes a specified threshold.

    Args:
        s (SingleSession): An authenticated session object.
        alpha_id (str): The ID of the alpha.
        threshold (float, optional): The correlation threshold. Defaults to 0.7.

    Returns:
        pandas.DataFrame: A DataFrame containing the test result.

    Raises:
        requests.exceptions.RequestException: If there's an error in the API request.
    """

    self_corr_df = get_self_corr(s, alpha_id)
    if self_corr_df.empty:
        result = [
            {
                "test": "SELF_CORRELATION",
                "result": "PASS",
                "limit": threshold,
                "value": 0,
                "alpha_id": alpha_id,
            }
        ]
    else:
        value = self_corr_df["correlation"].max()
        result = [
            {
                "test": "SELF_CORRELATION",
                "result": "PASS" if value < threshold else "FAIL",
                "limit": threshold,
                "value": value,
                "alpha_id": alpha_id,
            }
        ]
    return pd.DataFrame(result)


def get_check_submission(s: SingleSession, alpha_id: str) -> pd.DataFrame:
    """
    Retrieve the submission check results for a specific alpha.

    Args:
        s (SingleSession): An authenticated session object.
        alpha_id (str): The ID of the alpha.

    Returns:
        pandas.DataFrame: A DataFrame containing the submission check results.

    Raises:
        requests.exceptions.RequestException: If there's an error in the API request.
    """

    while True:
        result = s.get(brain_api_url + "/alphas/" + alpha_id + "/check")
        if "retry-after" in result.headers:
            time.sleep(float(result.headers["Retry-After"]))
        else:
            break
    if result.json().get("is", 0) == 0:
        logger.warning(f"Cant check submission alpha_id {alpha_id}. {result.json()}")
        return pd.DataFrame()

    checks_df = pd.DataFrame(result.json()["is"]["checks"]).assign(alpha_id=alpha_id)

    return checks_df


def simulate_multi_alpha(
    s: SingleSession,
    simulate_data_list: list,
    tag_to_set: str = "ace_tag",
    *,
    max_wait_seconds: int = 1800,
    should_cancel=None,
    progress=None,
) -> list[dict]:
    """Simulate a batch with bounded polling and observable phases."""
    s = check_session_and_relogin(s)
    if len(simulate_data_list) == 1:
        return [simulate_single_alpha(s, simulate_data_list[0],max_wait_seconds=max_wait_seconds,should_cancel=should_cancel,progress=progress)]
    _ace_progress(progress,phase="brain_submit",message=f"submitting {len(simulate_data_list)} simulations to BRAIN…")
    try:
        simulate_response = start_simulation(s, simulate_data_list)
    except requests.RequestException as exc:
        return [{"alpha_id":None,"simulate_data":x,"error":f"BRAIN submit failed: {type(exc).__name__}"} for x in simulate_data_list]
    simulation_result = multisimulation_progress(s, simulate_response,max_wait_seconds=max_wait_seconds,should_cancel=should_cancel,progress=progress)
    errs = simulation_result.get("errors", []) or []
    err_rows=[]; indexed_errors={}; batch_errors=[]
    for e in errs:
        if isinstance(e,dict):
            idx=e.get("index");original=simulate_data_list[idx] if isinstance(idx,int) and 0<=idx<len(simulate_data_list) else {}
            row={"alpha_id":None,"simulate_data":original,"error":e.get("message") or e.get("status") or "failed",
                 "error_kind":e.get("kind") or "brain_failure","status":e.get("status"),"simulation_id":e.get("simulation_id")}
            err_rows.append(row)
            if isinstance(idx,int) and 0<=idx<len(simulate_data_list):indexed_errors[idx]=row
            else:batch_errors.append(row)
        else:
            row={"alpha_id":None,"simulate_data":{},"error":str(e),"error_kind":"brain_failure"};err_rows.append(row);batch_errors.append(row)
    if not simulation_result["completed"]:
        # A batch-level failure means every submitted configuration in that batch failed to
        # produce an alpha. Return one diagnostic row per original item so ACE can report the
        # true failed-config count and classify the cause instead of showing an opaque batch loss.
        fallback=(batch_errors[0] if batch_errors else (err_rows[0] if err_rows else {"error":"simulation failed","error_kind":"brain_failure"}))
        rows=[]
        for i,item in enumerate(simulate_data_list):
            src=indexed_errors.get(i,fallback)
            rows.append({"alpha_id":None,"simulate_data":item,"error":src.get("error") or "simulation failed",
                         "error_kind":src.get("error_kind") or "brain_failure","status":src.get("status"),
                         "simulation_id":src.get("simulation_id")})
        return rows
    result=[{"alpha_id":x["id"],"simulate_data":{"type":x["type"],"settings":x["settings"],"regular":x["regular"]["code"]}} for x in simulation_result["result"]]
    _=[set_alpha_properties(s,x["id"],tags=[tag_to_set]) for x in simulation_result["result"]]
    return result+err_rows

def get_specified_alpha_stats(
    s: SingleSession,
    alpha_id: Union[str, None],
    simulate_data: dict,
    get_pnl: bool = False,
    get_stats: bool = False,
    save_pnl_file: bool = False,
    save_stats_file: bool = False,
    save_result_file: bool = False,
    check_submission: bool = False,
    check_self_corr: bool = False,
    check_prod_corr: bool = False,
) -> dict:
    """
    Retrieve and process specified statistics for a given alpha.

    Args:
        s (SingleSession): The authenticated session object.
        alpha_id (str): The ID of the alpha to retrieve statistics for.
        simulate_data (dict): The original simulation data for the alpha.
        get_pnl (bool, optional): Whether to retrieve PnL data. Defaults to False.
        get_stats (bool, optional): Whether to retrieve yearly stats. Defaults to False.
        save_pnl_file (bool, optional): Whether to save PnL data to a file. Defaults to False.
        save_stats_file (bool, optional): Whether to save yearly stats to a file. Defaults to False.
        save_result_file (bool, optional): Whether to save the simulation result to a file. Defaults to False.
        check_submission (bool, optional): Whether to perform submission checks. Defaults to False.
        check_self_corr (bool, optional): Whether to check self-correlation. Defaults to False.
        check_prod_corr (bool, optional): Whether to check production correlation. Defaults to False.

    Returns:
        dict: A dictionary containing various statistics and information about the alpha.

    Raises:
        requests.exceptions.RequestException: If there's an error retrieving data from the API.
    """
    pnl = None
    stats = None
    s = check_session_and_relogin(s)
    logger.debug(f"Session (ID: {id(s)}) used in get_specified_alpha_stats for alpha_id: {alpha_id}")
    if alpha_id is None:
        return {
            "alpha_id": None,
            "simulate_data": simulate_data,
            "is_stats": None,
            "pnl": pnl,
            "stats": stats,
            "is_tests": None,
            "train": None,
            "test": None,
        }

    result = get_simulation_result_json(s, alpha_id)
    try:
        region = result["settings"]["region"]
        is_stats = pd.DataFrame([{key: value for key, value in result['is'].items() if key != 'checks'}]).assign(
            alpha_id=alpha_id
        )
    except Exception as e:
        logger.error(f"Failed to retrieve simulation result for alpha_id {alpha_id}: {result}, {e}")
    train = result["train"]
    test = result["test"]
    is_stats = pd.DataFrame([{key: value for key, value in result["is"].items() if key != "checks"}]).assign(
        alpha_id=alpha_id
    )

    if get_pnl:
        pnl = get_alpha_pnl(s, alpha_id)
        if save_pnl_file:
            save_pnl(pnl, alpha_id, region)

    if get_stats:
        stats = get_alpha_yearly_stats(s, alpha_id)
        if save_stats_file:
            save_yearly_stats(stats, alpha_id, region)

    if save_result_file:
        save_simulation_result(result)

    is_tests = pd.DataFrame(result["is"]["checks"]).assign(alpha_id=alpha_id)

    if check_submission:
        is_tests = get_check_submission(s, alpha_id)

        return {
            "alpha_id": alpha_id,
            "simulate_data": simulate_data,
            "is_stats": is_stats,
            "pnl": pnl,
            "stats": stats,
            "is_tests": is_tests,
            "train": train,
            "test": test,
        }

    if check_self_corr and not check_submission:
        self_corr_test = check_self_corr_test(s, alpha_id)
        is_tests = (
            pd.concat([is_tests, pd.DataFrame([self_corr_test])], ignore_index=True)
            .drop_duplicates(subset=["test"], keep="last")
            .reset_index(drop=True)
        )
    if check_prod_corr and not check_submission:
        prod_corr_test = check_prod_corr_test(s, alpha_id)
        is_tests = (
            pd.concat([is_tests, pd.DataFrame([prod_corr_test])], ignore_index=True)
            .drop_duplicates(subset=["test"], keep="last")
            .reset_index(drop=True)
        )

    return {
        "alpha_id": alpha_id,
        "simulate_data": simulate_data,
        "is_stats": is_stats,
        "pnl": pnl,
        "stats": stats,
        "is_tests": is_tests,
        "train": train,
        "test": test,
    }


def simulate_single_alpha(
    s: SingleSession,
    simulate_data: dict,
    *,
    max_wait_seconds: int = 1800,
    should_cancel=None,
    progress=None,
) -> dict:
    s = check_session_and_relogin(s)
    _ace_progress(progress,phase="brain_submit",message="submitting simulation to BRAIN…")
    try:
        simulate_response = start_simulation(s, simulate_data)
    except requests.RequestException as exc:
        return {"alpha_id":None,"simulate_data":simulate_data,"error":f"BRAIN submit failed: {type(exc).__name__}"}
    simulation_result = simulation_progress(s, simulate_response,max_wait_seconds=max_wait_seconds,should_cancel=should_cancel,progress=progress)
    if not simulation_result["completed"]:
        return {"alpha_id": None, "simulate_data": simulate_data,"error":simulation_result.get("error") or "simulation failed"}
    return {"alpha_id": simulation_result["result"]["id"], "simulate_data": simulate_data}

def simulate_alpha_list(
    s: SingleSession,
    alpha_list: list,
    limit_of_concurrent_simulations: int = 3,
    simulation_config: dict = DEFAULT_CONFIG,
) -> list:
    """
    Simulate a list of alphas concurrently.

    Args:
        s (SingleSession): The authenticated session object.
        alpha_list (list): A list of alpha configurations to simulate.
        limit_of_concurrent_simulations (int, optional): The maximum number of concurrent simulations. Defaults to 3.
        simulation_config (dict, optional): Configuration for the simulation. Defaults to DEFAULT_CONFIG.

    Returns:
        list: A list of dictionaries containing simulation results for each alpha.

    Raises:
        requests.exceptions.RequestException: If there's an error during the simulation process.
    """
    if (limit_of_concurrent_simulations < 1) or (limit_of_concurrent_simulations > 8):
        logger.warning("Limit of concurrent simulation should be 1..8, will be set to 3")
        limit_of_concurrent_simulations = 3

    result_list = []

    with ThreadPool(limit_of_concurrent_simulations) as pool:
        with tqdm.tqdm(total=len(alpha_list)) as pbar:
            for result in pool.imap_unordered(partial(simulate_single_alpha, s), alpha_list):
                result_list.append(result)
                pbar.update()

    stats_list_result = []

    def func(x):
        return get_specified_alpha_stats(s, x["alpha_id"], x["simulate_data"], **simulation_config)

    with ThreadPool(3) as pool:
        for result in pool.map(func, result_list):
            stats_list_result.append(result)

    return _delete_duplicates_from_result(stats_list_result)


def simulate_alpha_list_multi(
    s: SingleSession,
    alpha_list: list,
    limit_of_concurrent_simulations: int = 3,
    limit_of_multi_simulations: int = 10,
    simulation_config: dict = DEFAULT_CONFIG,
) -> list:
    """
    Simulate a list of alphas using multi-simulation when possible.

    Args:
        s (SingleSession): An authenticated session object.
        alpha_list (list): A list of alpha configurations to simulate.
        limit_of_concurrent_simulations (int, optional): The maximum number of concurrent simulation batches. Defaults to 3.
        limit_of_multi_simulations (int, optional): The maximum number of alphas in a multi-simulation. Defaults to 3.
        simulation_config (dict, optional): Configuration for the simulation. Defaults to DEFAULT_CONFIG.

    Returns:
        list: A list of dictionaries containing simulation results for each alpha.

    Raises:
        requests.exceptions.RequestException: If there's an error in the API requests.
    """
    if (limit_of_multi_simulations < 2) or (limit_of_multi_simulations > 10):
        logger.warning("Limit of multi-simulation should be 2..10, will be set to 10")
        limit_of_multi_simulations = 10
    if (limit_of_concurrent_simulations < 1) or (limit_of_concurrent_simulations > 8):
        logger.warning("Limit of concurrent simulation should be 1..8, will be set to 3")
        limit_of_concurrent_simulations = 3
    if any(d["type"] == "SUPER" for d in alpha_list):
        logger.warning("Multi-Simulation is not supported for SuperAlphas, single concurrent simulations will be used")
        return simulate_alpha_list(
            s,
            alpha_list,
            limit_of_concurrent_simulations=3,
            simulation_config=simulation_config,
        )

    tasks = [
        alpha_list[i : i + limit_of_multi_simulations] for i in range(0, len(alpha_list), limit_of_multi_simulations)
    ]
    result_list = []

    with ThreadPool(limit_of_concurrent_simulations) as pool:
        with tqdm.tqdm(total=len(tasks)) as pbar:
            for result in pool.imap_unordered(partial(simulate_multi_alpha, s), tasks):
                result_list.append(result)
                pbar.update()
    result_list_flat = [item for sublist in result_list for item in sublist]

    stats_list_result = []

    def func(x):
        return get_specified_alpha_stats(s, x["alpha_id"], x["simulate_data"], **simulation_config)

    with ThreadPool(3) as pool:
        for result in pool.map(func, result_list_flat):
            stats_list_result.append(result)

    return _delete_duplicates_from_result(stats_list_result)


def _delete_duplicates_from_result(result: list) -> list:
    """
    Remove duplicate alpha results from the simulation output.

    Args:
        result (list): A list of dictionaries containing simulation results.

    Returns:
        list: A deduplicated list of simulation results.
    """
    alpha_id_lst = []
    result_new = []
    for x in result:
        if x["alpha_id"] is not None:
            if x["alpha_id"] not in alpha_id_lst:
                result_new.append(x)
                alpha_id_lst.append(x["alpha_id"])
        else:
            result_new.append(x)
    return result_new


def set_alpha_properties(
    s: SingleSession,
    alpha_id: str,
    name: Union[str, object] = _UNSET,
    color: Union[str, object] = _UNSET,
    category: Union[Category, object] = _UNSET,
    regular_desc: Union[str, object] = _UNSET,
    selection_desc: Union[str, object] = _UNSET,
    combo_desc: Union[str, object] = _UNSET,
    osmosis_points: Union[int, object] = _UNSET,
    tags: Union[list[str], object] = _UNSET,
) -> requests.Response:
    """
    Update the properties of an alpha.

    Args:
        s (SingleSession): An authenticated session object.
        alpha_id (str): The ID of the alpha to update.
        name (str, optional): The new name for the alpha. If not ptovided - is not changed.
            If set to None - description is removed.
        color (str, optional): The new color for the alpha. If not ptovided - is not changed.
            If set to None - color is removed.
        category (str, optional): Alpha category. If not ptovided - is not changed.
            If set to None - category is removed.
        regular_desc (str, optional): Description for regular alpha. If not ptovided - is not changed.
            If set to None - description is removed.
        selection_desc (str, optional): Description for the selection part of a super alpha. If not ptovided - is not changed.
        combo_desc (str, optional): Description for the combo part of a super alpha. If not ptovided - is not changed.
        osmosis_points (int, optional): Osmosis points, int from 1 to 100_000. If not ptovided - is not changed.
            If set to None - points are removed.
        tags (list, optional): List of tags to apply to the alpha. If not ptovided - is not changed.
            If set to empty list - [] tags are removed.

    Returns:
        requests.Response: The response object from the API call.
    """

    if osmosis_points is not _UNSET and osmosis_points is not None:
        if not isinstance(osmosis_points, int):
            raise TypeError(f"osmosis_points must be int or None, got {type(osmosis_points)!r}")
        if not (1 <= osmosis_points <= 100_000):
            raise ValueError(f"osmosis_points must be between 1 and 100000, got {osmosis_points}")
    option_map = {
        "name": name,
        "color": color,
        "category": category,
        "tags": tags,
        "osmosisPoints": osmosis_points,
        "regular": {"description": regular_desc} if regular_desc is not _UNSET else _UNSET,
        "selection": {"description": selection_desc} if selection_desc is not _UNSET else _UNSET,
        "combo": {"description": combo_desc} if combo_desc is not _UNSET else _UNSET,
    }
    params = {k: v for k, v in option_map.items() if v is not _UNSET}
    response = s.patch(brain_api_url + "/alphas/" + alpha_id, json=params)

    return response


def _get_alpha_pnl(
    s: SingleSession,
    alpha_id: str,
    pnl_type: str = "pnl",
) -> pd.DataFrame:
    """
    Retrieve the PnL data for a specific alpha.

    Args:
        s (SingleSession): An authenticated session object.
        alpha_id (str): The ID of the alpha.
        pnl_type (str): 'pnl' to get cumulative pnl, 'daily-pnl' to get daily pnl.

    Returns:
        pandas.DataFrame: A DataFrame containing the PnL data for the alpha.
    """

    while True:
        result = s.get(brain_api_url + "/alphas/" + alpha_id + f"/recordsets/{pnl_type}")
        if "retry-after" in result.headers:
            time.sleep(float(result.headers["Retry-After"]))
        else:
            break
    pnl = result.json()
    if pnl.get("records", 0) == 0:
        return pd.DataFrame()
    columns = [dct["name"] for dct in pnl["schema"]["properties"]]
    pnl_df = (
        pd.DataFrame(pnl["records"], columns=columns)
        .assign(alpha_id=alpha_id, date=lambda x: pd.to_datetime(x.date, format="%Y-%m-%d"))
        .set_index("date")
    )
    return pnl_df


def get_alpha_pnl(s: SingleSession, alpha_id: str) -> pd.DataFrame:
    """
    Retrieve the cumulative PnL data for a specific alpha.

    Args:
        s (SingleSession): An authenticated session object.
        alpha_id (str): The ID of the alpha.

    Returns:
        pandas.DataFrame: A DataFrame containing the PnL data for the alpha.
    """

    return _get_alpha_pnl(s, alpha_id, "pnl")


def get_alpha_yearly_stats(s: SingleSession, alpha_id: str) -> pd.DataFrame:
    """
    Retrieve the yearly statistics for a specific alpha.

    Args:
        s (SingleSession): An authenticated session object.
        alpha_id (str): The ID of the alpha.

    Returns:
        pandas.DataFrame: A DataFrame containing the yearly statistics for the alpha.
    """

    while True:
        result = s.get(brain_api_url + "/alphas/" + alpha_id + "/recordsets/yearly-stats")
        if "retry-after" in result.headers:
            time.sleep(float(result.headers["Retry-After"]))
        else:
            break
    stats = result.json()

    if stats.get("records", 0) == 0:
        return pd.DataFrame()
    columns = [dct["name"] for dct in stats["schema"]["properties"]]
    yearly_stats_df = pd.DataFrame(stats["records"], columns=columns).assign(alpha_id=alpha_id)
    return yearly_stats_df


def _check_rate_limit(response: requests.Response) -> None:
    """Sleep based on rate-limit headers."""

    header_keys = {
        "limit_minute": "x-ratelimit-limit-minute",
        "remaining_minute": "x-ratelimit-remaining-minute",
        "limit_second": "x-ratelimit-limit-second",
        "remaining_second": "x-ratelimit-remaining-second",
    }
    parsed = {}
    for key, header_name in header_keys.items():
        val = response.headers.get(header_name)
        if val is None:
            logger.warning(f"Failed to parse rate-limit values: missing header {header_name}")
            return
        try:
            parsed[key] = int(val)
        except (ValueError, TypeError):
            parsed[key] = 30
            logger.warning(f"Failed to parse rate-limit values: cannot convert {header_name}={val} to int")
            return
    logger.debug(
        f"""
        Rate limit:
        remaining_minute={parsed["remaining_minute"]},
        limit_minute={parsed["limit_minute"]};
        remaining_second={parsed["remaining_second"]},
        limit_second={parsed["limit_second"]}
        """
    )
    if parsed["remaining_second"] < 1:
        logger.debug(f"Status code: {response.status_code}, sleep 1 sec")
        time.sleep(1)
    if parsed["remaining_minute"] <= 1:
        logger.info(f"Rate limit {parsed['limit_minute']} reached (per minute). Sleeping for a minute...")
        time.sleep(60)


def get_datasets(
    s: SingleSession,
    instrument_type: str = "EQUITY",
    region: str = "USA",
    delay: int = 1,
    universe: str = "TOP3000",
    theme: Optional[bool] = None,
) -> pd.DataFrame:
    """
    Retrieve available datasets based on specified parameters.

    Args:
        s (SingleSession): An authenticated session object.
        instrument_type (str, optional): The type of instrument. Defaults to "EQUITY".
        region (str, optional): The region. Defaults to "USA".
        delay (int, optional): The delay. Defaults to 1.
        universe (str, optional): The universe. Defaults to "TOP3000".
        theme (bool | None, optional):
            - True  -> return only datasets that are in a theme
            - False -> return only datasets that are not in a theme
            - None  -> ignore theme filter (all datasets)
          Defaults to None.

    Returns:
        pandas.DataFrame: A DataFrame containing information about available datasets.
    """
    url = (
        brain_api_url
        + "/data-sets?"
        + f"instrumentType={instrument_type}&region={region}&delay={delay}&universe={universe}"
    )
    if theme is not None:
        theme_str = "true" if theme else "false"
        url += f"&theme={theme_str}"
    result = s.get(url)
    _check_rate_limit(result)
    datasets_df = pd.DataFrame(result.json()["results"])
    datasets_df = expand_dict_columns(datasets_df)
    return datasets_df


def get_datafields(
    s: SingleSession,
    instrument_type: str = "EQUITY",
    region: str = "USA",
    delay: int = 1,
    universe: str = "TOP3000",
    dataset_id: str = "",
    data_type: str = "MATRIX",
    search: str = "",
) -> pd.DataFrame:
    """
    Retrieve available datafields based on specified parameters.

    Args:
        s (SingleSession): An authenticated session object.
        instrument_type (str, optional): The type of instrument. Defaults to "EQUITY".
        region (str, optional): The region. Defaults to "USA".
        delay (int, optional): The delay. Defaults to 1.
        universe (str, optional): The universe. Defaults to "TOP3000".
        theme (str, optional): The theme. Defaults to "false".
        dataset_id (str, optional): The ID of a specific dataset. Defaults to "".
        data_type (str, optional): The type of data. Defaults to "MATRIX".
        search (str, optional): A search string to filter datafields. Defaults to "".

    Returns:
        pandas.DataFrame: A DataFrame containing information about available datafields.
    """
    type_param = f"&type={data_type}" if data_type != "ALL" else ""
    if len(search) == 0:
        url_template = (
            brain_api_url
            + "/data-fields?"
            + f"&instrumentType={instrument_type}"
            + f"&region={region}&delay={str(delay)}&universe={universe}{type_param}&dataset.id={dataset_id}&limit=50"
            + "&offset={x}"
        )
        count = s.get(url_template.format(x=0)).json()["count"]
        if count == 0:
            logger.warning(
                f"No fields found: region={region}, delay={str(delay)}, universe={universe}, "
                f"type={data_type}, dataset.id={dataset_id}"
            )
            return pd.DataFrame()

    else:
        url_template = (
            brain_api_url
            + "/data-fields?"
            + f"&instrumentType={instrument_type}"
            + f"&region={region}&delay={str(delay)}&universe={universe}{type_param}&limit=50"
            + f"&search={search}"
            + "&offset={x}"
        )
        count = 100

    max_try = 5
    datafields_list = []
    for x in range(0, count, 50):
        for _ in range(max_try):
            datafields = s.get(url_template.format(x=x))
            if "results" in datafields.json():
                break
            time.sleep(5)

        datafields_list.append(datafields.json()["results"])

    datafields_list_flat = [item for sublist in datafields_list for item in sublist]

    datafields_df = pd.DataFrame(datafields_list_flat)
    datafields_df = expand_dict_columns(datafields_df)
    return datafields_df


def get_operators(s: SingleSession) -> pd.DataFrame:
    """
    Fetches and processes the list of operators from the WorldQuant Brain API.

    This function retrieves the operators from the provided session `s`,
    explodes the 'scope' column (which contains lists) into separate rows,
    and returns the resulting DataFrame.

    Args:
    s (SingleSession): An authenticated session object.

    Returns:
    pd.DataFrame: A DataFrame containing the operators with each scope entry
    as a separate row.
    """
    df = pd.DataFrame(s.get(brain_api_url + "/operators").json())
    return df.explode('scope').reset_index(drop=True)


def get_instrument_type_region_delay(s: SingleSession) -> pd.DataFrame:
    """
    Retrieves and organizes instrument type, region, and delay data into a DataFrame.

    Parameters:
        s (SingleSession): The session object used for making the API call.

    Returns:
        df (pd.DataFrame): A DataFrame containing the instrument type, region, delay, universe, and neutralization data.

    The function fetches the settings options from the simulations endpoint and extracts the 'Instrument type',
    'Region', 'Universe', 'Delay', and 'Neutralization' data. It then organizes this data into a list of dictionaries,
    each containing the instrument type, region, delay, universe, and neutralization for a particular combination
    of instrument type, region, and delay. This list is then converted into a DataFrame and returned.
    """

    settings_options = s.options(brain_api_url + '/simulations').json()['actions']['POST']['settings']['children']
    data = [
        {settings_options[key]['label']: settings_options[key]['choices']}
        for key in settings_options.keys()
        if settings_options[key]['type'] == 'choice'
    ]

    instrument_type_data = {}
    region_data = {}
    universe_data = {}
    delay_data = {}
    neutralization_data = {}

    for item in data:
        if 'Instrument type' in item:
            instrument_type_data = item['Instrument type']
        elif 'Region' in item:
            region_data = item['Region']['instrumentType']
        elif 'Universe' in item:
            universe_data = item['Universe']['instrumentType']
        elif 'Delay' in item:
            delay_data = item['Delay']['instrumentType']
        elif 'Neutralization' in item:
            neutralization_data = item['Neutralization']['instrumentType']

    data_list = []

    for instrument_type in instrument_type_data:
        for region in region_data[instrument_type['value']]:
            for delay in delay_data[instrument_type['value']]['region'][region['value']]:
                row = {'InstrumentType': instrument_type['value'], 'Region': region['value'], 'Delay': delay['value']}
                row['Universe'] = [
                    item['value'] for item in universe_data[instrument_type['value']]['region'][region['value']]
                ]
                row['Neutralization'] = [
                    item['value'] for item in neutralization_data[instrument_type['value']]['region'][region['value']]
                ]
                data_list.append(row)

    df = (
        pd.DataFrame(data_list)
        .sort_values(
            by=['InstrumentType', 'Region', 'Delay'],
            ascending=False,
        )
        .reset_index(drop=True)
    )
    return df


def performance_comparison(
    s: SingleSession, alpha_id: str, team_id: Optional[str] = None, competition: Optional[str] = None
) -> dict:
    """
    Retrieve performance comparison data for merged performance check.

    Args:
        s (SingleSession): An authenticated session object.
        alpha_id (str): The ID of the alpha.
        team_id (str, optional): The ID of the team for comparison. Defaults to None.
        competition (str, optional): The ID of the competition for comparison. Defaults to None.

    Returns:
        dict: A dictionary containing the performance comparison data.

    Raises:
        requests.exceptions.RequestException: If there's an error in the API request.
    """
    if competition is not None:
        part_url = f"competitions/{competition}"
    elif team_id is not None:
        part_url = f"teams/{team_id}"
    else:
        part_url = "users/self"
    while True:
        result = s.get(brain_api_url + f"/{part_url}/alphas/" + alpha_id + "/before-and-after-performance")
        if "retry-after" in result.headers:
            time.sleep(float(result.headers["Retry-After"]))
        else:
            break
    if result.json().get("stats", 0) == 0:
        logger.warning(f"Cant get performance comparison for alpha_id {alpha_id}. {result.json()}")
        return {}
    if result.status_code != 200:
        logger.warning(f"Cant get performance comparison for alpha_id {alpha_id}. {result.json()}")
        return {}

    return result.json()




def construct_selection_expression(
    selection: str,
    instrument_type: Literal["EQUITY"] = "EQUITY",
    region: str = "USA",
    delay: Literal[0, 1] = 1,
    selection_limit: int = 1000,
    selection_handling: str = "POSITIVE",
) -> dict:
    """
    Construct a dictionary containing parameters for a selection expression.

    This function creates a dictionary with the necessary parameters to define
    a selection expression for use in super alpha simulations.

    Args:
        selection (str): The selection expression to be used.
        instrument_type (str, optional): Instrument type to use.
            Defaults to "EQUITY".
        region (str, optional): The geographic region for the selection.
            Defaults to "USA".
        delay (int, optional): The delay parameter for the selection.
            Defaults to 1.
        selection_limit (int, optional): The maximum number of instruments
            to be selected. Defaults to 1000.
        selection_handling (str, optional): The method for handling the
            selection. Defaults to "POSITIVE".

    Returns:
        dict: A dictionary containing the constructed selection expression
        parameters, ready to be used in API calls or other functions.
    """
    selection_data = {
        "settings.instrumentType": instrument_type,
        "settings.region": region,
        "settings.delay": delay,
        "selection": selection,
        "limit": 10,
        "selectionLimit": selection_limit,
        "selectionHandling": selection_handling,
    }
    return selection_data


def run_selection(s: SingleSession, selection_data: dict) -> dict:
    """
    Run a selection simulation using the provided selection data.

    Args:
        s (SingleSession): An authenticated session object.
        selection_data (dict): A dictionary containing the selection parameters.

    Returns:
        dict: A dictionary containing the count of selected alphas and any messages.

    Raises:
        requests.exceptions.RequestException: If there's an error in the API request.
    """
    selection_response = s.get(brain_api_url + "/simulations/super-selection", params=selection_data)
    r = selection_response.json()
    selected_alphas_count = r.get("count")
    message = r.get("message", "")
    time.sleep(2)
    return {"selected_alphas_count": selected_alphas_count, "message": message}




def get_alpha_daily_pnl(s: SingleSession, alpha_id: str) -> pd.DataFrame:
    """
    Retrieve the daily PnL data for a specific alpha.

    Args:
        s (SingleSession): An authenticated session object.
        alpha_id (str): The ID of the alpha.

    Returns:
        pandas.DataFrame: A DataFrame containing the PnL data for the alpha.
    """

    return _get_alpha_pnl(s, alpha_id, "daily-pnl")


def submit_alpha(s: SingleSession, alpha_id: str) -> bool:
    """
    Submit an alpha for evaluation.

    Args:
        s (SingleSession): An authenticated session object.
        alpha_id (str): The ID of the alpha to submit.

    Returns:
        bool: True if the submission was successful, False otherwise.

    Raises:
        requests.exceptions.RequestException: If there's an error in the API request.
    """
    result = s.post(brain_api_url + "/alphas/" + alpha_id + "/submit")
    while True:
        if "retry-after" in result.headers:
            time.sleep(float(result.headers["Retry-After"]))
            result = s.get(brain_api_url + "/alphas/" + alpha_id + "/submit")
        else:
            break
    return result.status_code == 200


