#include <jni.h>
#include <string>
#include <vector>
#include <cstdlib>
#include <cstring>
#include <unistd.h>
#include <pthread.h>
#include <android/log.h>
#include <node.h>

static int pfd_stdout[2];
static int pfd_stderr[2];
static pthread_t thr_stdout;
static pthread_t thr_stderr;
static const char *LOG_TAG = "SpeedNetNode";

static void *pipe_logger_thread(void *arg) {
    int *fds = static_cast<int *>(arg);
    int read_fd = fds[0];
    int prio = fds[1];
    char buf[1024];
    ssize_t n;
    while ((n = read(read_fd, buf, sizeof(buf) - 1)) > 0) {
        if (buf[n - 1] == '\n') {
            --n;
        }
        buf[n] = '\0';
        __android_log_write(prio, LOG_TAG, buf);
    }
    return nullptr;
}

static void start_stdio_redirect() {
    setvbuf(stdout, nullptr, _IOLBF, 0);
    setvbuf(stderr, nullptr, _IOLBF, 0);

    if (pipe(pfd_stdout) == 0) {
        dup2(pfd_stdout[1], STDOUT_FILENO);
        static int out_cfg[2];
        out_cfg[0] = pfd_stdout[0];
        out_cfg[1] = ANDROID_LOG_INFO;
        pthread_create(&thr_stdout, nullptr, pipe_logger_thread, out_cfg);
        pthread_detach(thr_stdout);
    }
    if (pipe(pfd_stderr) == 0) {
        dup2(pfd_stderr[1], STDERR_FILENO);
        static int err_cfg[2];
        err_cfg[0] = pfd_stderr[0];
        err_cfg[1] = ANDROID_LOG_WARN;
        pthread_create(&thr_stderr, nullptr, pipe_logger_thread, err_cfg);
        pthread_detach(thr_stderr);
    }
}

extern "C" JNIEXPORT jint JNICALL
Java_com_speednetrupsha_billing_NodeRuntimeBridge_startNodeWithArguments(
    JNIEnv *env,
    jclass /* clazz */,
    jobjectArray arguments,
    jobjectArray envPairs
) {
    if (envPairs != nullptr) {
        jsize envCount = env->GetArrayLength(envPairs);
        for (jsize i = 0; i < envCount; i++) {
            jstring pairObj = static_cast<jstring>(env->GetObjectArrayElement(envPairs, i));
            if (!pairObj) continue;
            const char *pairStr = env->GetStringUTFChars(pairObj, nullptr);
            if (pairStr) {
                const char *eq = std::strchr(pairStr, '=');
                if (eq && eq > pairStr) {
                    std::string key(pairStr, eq - pairStr);
                    std::string val(eq + 1);
                    setenv(key.c_str(), val.c_str(), 1);
                }
                env->ReleaseStringUTFChars(pairObj, pairStr);
            }
            env->DeleteLocalRef(pairObj);
        }
    }

    jsize argc = env->GetArrayLength(arguments);
    size_t totalBytes = 0;
    std::vector<std::string> argStrings;
    argStrings.reserve(argc);

    for (jsize i = 0; i < argc; i++) {
        jstring argObj = static_cast<jstring>(env->GetObjectArrayElement(arguments, i));
        const char *cstr = env->GetStringUTFChars(argObj, nullptr);
        std::string s = cstr ? std::string(cstr) : std::string();
        env->ReleaseStringUTFChars(argObj, cstr);
        env->DeleteLocalRef(argObj);
        totalBytes += s.size() + 1;
        argStrings.push_back(std::move(s));
    }

    // libuv requires argv strings to occupy one contiguous memory block
    char *argsBuffer = static_cast<char *>(std::calloc(totalBytes, sizeof(char)));
    std::vector<char *> argv(argc);
    char *cursor = argsBuffer;
    for (jsize i = 0; i < argc; i++) {
        argv[i] = cursor;
        std::memcpy(cursor, argStrings[i].c_str(), argStrings[i].size() + 1);
        cursor += argStrings[i].size() + 1;
    }

    start_stdio_redirect();
    __android_log_print(ANDROID_LOG_INFO, LOG_TAG, "Starting embedded Node.js runtime (%d args)", argc);

    int exitCode = node::Start(argc, argv.data());

    std::free(argsBuffer);
    return static_cast<jint>(exitCode);
}
